import { chromium, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { parse } from 'jsonc-parser';
import { execFileSync } from 'node:child_process';

const config = parse(readFileSync('backend/wrangler.jsonc', 'utf8'));
const base = config.vars.APP_ORIGIN;
const secretFile = process.env.RIPPLE_VERIFY_SECRET_FILE;
if (!secretFile || !config.vars.SMTP_USER?.endsWith('@gmail.com'))
  throw new Error(
    'Live verification requires RIPPLE_VERIFY_SECRET_FILE pointing to private SMTP secret JSON. Only unique aliases of the configured sender receive test emails.',
  );
if (!base.startsWith('https://') || base.includes('.example'))
  throw new Error('Configure the production HTTPS origin first.');
const browser = await chromium.launch();
const contexts = [await browser.newContext(), await browser.newContext()];
const pages = await Promise.all(contexts.map((c) => c.newPage()));
const users = [];
const testEmails = [];
let conversation;
const errors = [];
for (const page of pages) {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /Content Security Policy|Refused to|hydration/i.test(message.text())
    )
      errors.push(message.text());
  });
}
async function checked(response, expected = 200) {
  if (response.status() !== expected)
    throw new Error(
      `HTTP ${response.status()} on ${response.url()}: ${(await response.text()).slice(0, 300)}`,
    );
  return response.json();
}
try {
  const health = await checked(await contexts[0].request.get(`${base}/api/health`));
  expect(health.status).toBe('ok');
  const landing = await pages[0].goto(base);
  expect(landing.status()).toBe(200);
  expect(landing.headers()['content-security-policy']).toContain('sha256-');
  await expect(pages[0].getByRole('button', { name: 'Let’s talk' })).toBeVisible();
  await pages[0].screenshot({ path: 'docs/live-sign-in.png', fullPage: true });
  for (let i = 0; i < 2; i++) {
    const username = `verify_${randomBytes(6).toString('hex')}`;
    const password = randomBytes(24).toString('base64url');
    const email = config.vars.SMTP_USER.replace('@', `+${username}@`);
    testEmails.push(email);
    await pages[i].goto(base);
    await pages[i].getByRole('button', { name: 'Make yourself at home' }).click();
    await pages[i]
      .getByLabel('YOUR NAME', { exact: true })
      .fill(`Deployment Check ${i ? 'B' : 'A'}`);
    await pages[i].getByLabel('USERNAME', { exact: true }).fill(username);
    await pages[i].getByLabel('EMAIL ADDRESS', { exact: true }).fill(email);
    await pages[i].getByLabel('PASSWORD', { exact: true }).fill(password);
    const registration = pages[i].waitForResponse((r) => r.url().endsWith('/api/auth/register'));
    await pages[i].getByRole('button', { name: 'Create your account' }).click();
    const pending = await checked(await registration, 202);
    expect(pending.delivery_sent).toBe(true);
    expect((await contexts[i].request.get(`${base}/api/me`)).status()).toBe(401);
    await expect(pages[i].getByRole('heading', { name: 'Check your inbox.' })).toBeVisible();
    if (i === 0)
      await pages[i].screenshot({ path: 'docs/live-email-verification.png', fullPage: true });
    console.log(`Waiting for Gmail delivery for verification account ${i + 1}.`);
    const code = execFileSync(
      'uv',
      [
        'run',
        '--project',
        'backend',
        'python',
        'scripts/read-gmail-code.py',
        config.vars.SMTP_USER,
        email,
        secretFile,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 90000 },
    ).trim();
    await pages[i].reload();
    await pages[i].getByLabel('VERIFICATION CODE', { exact: true }).fill(code);
    const verification = pages[i].waitForResponse((r) =>
      r.url().endsWith('/api/auth/verify-email'),
    );
    await pages[i].getByRole('button', { name: 'Verify email', exact: true }).click();
    const response = await verification;
    const user = await checked(response);
    expect(user.email_verified).toBe(true);
    users.push(user.id);
    await pages[i].getByRole('button', { name: 'I’ve saved my key' }).click();
    const cookies = (await response.allHeaders())['set-cookie'] || '';
    expect(cookies.includes('Secure')).toBe(true);
    expect(cookies.includes('HttpOnly')).toBe(true);
    await checked(
      await contexts[i].request.post(`${base}/api/auth/logout`, {
        headers: { origin: base },
        data: {},
      }),
    );
    expect((await contexts[i].request.get(`${base}/api/me`)).status()).toBe(401);
    await checked(
      await contexts[i].request.post(`${base}/api/auth/login`, {
        headers: { origin: base },
        data: { login: username, password },
      }),
    );
  }
  conversation = await checked(
    await contexts[0].request.post(`${base}/api/conversations`, {
      headers: { origin: base },
      data: { user_ids: [users[1]] },
    }),
    201,
  );
  for (let i = 0; i < 2; i++) {
    await pages[i].goto(base);
    await expect(pages[i].getByText('All connected', { exact: true })).toBeVisible({
      timeout: 30000,
    });
    await pages[i]
      .getByRole('button', { name: new RegExp(`Deployment Check ${i ? 'A' : 'B'}`) })
      .first()
      .click();
    const close = pages[i].getByRole('button', { name: 'Close conversation information' });
    if (await close.isVisible()) await close.click();
  }
  const text = 'Live deployment verification: instant messaging';
  await pages[0].getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await pages[0].getByRole('button', { name: 'Send message', exact: true }).click();
  const incoming = pages[1].locator('.message-row.theirs').filter({ hasText: text });
  await expect(incoming).toBeVisible({ timeout: 30000 });
  await incoming.hover();
  await incoming.getByRole('button', { name: 'React to message', exact: true }).click();
  await incoming.getByRole('button', { name: 'React ❤️', exact: true }).click();
  await expect(pages[0].locator('.message-reactions')).toContainText('❤️');
  await incoming.hover();
  await incoming.getByRole('button', { name: 'Reply to message', exact: true }).click();
  await pages[1]
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Verified from another live session.');
  await pages[1].getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(pages[0].locator('.reply-preview').filter({ hasText: text })).toBeVisible();
  const history = await checked(
    await contexts[0].request.get(`${base}/api/conversations/${conversation.id}/messages`),
  );
  const original = history.messages.find((m) => m.text === text);
  await checked(
    await contexts[0].request.patch(`${base}/api/messages/${original.id}`, {
      headers: { origin: base },
      data: { text: `${text} (edited)`, version: original.version },
    }),
  );
  await expect(
    pages[1].locator('.message-bubble').filter({ hasText: `${text} (edited)` }),
  ).toBeVisible();
  const upload = await checked(
    await contexts[0].request.post(`${base}/api/attachments`, {
      headers: { origin: base },
      multipart: {
        file: {
          name: 'verification.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('Private live attachment verification'),
        },
      },
    }),
    201,
  );
  await checked(
    await contexts[0].request.post(`${base}/api/conversations/${conversation.id}/messages`, {
      headers: { origin: base },
      data: { client_id: crypto.randomUUID(), attachment_id: upload.id },
    }),
    201,
  );
  const download = await contexts[1].request.get(`${base}/api/attachments/${upload.id}`);
  expect(download.status()).toBe(200);
  expect(await download.text()).toBe('Private live attachment verification');
  const anonymous = await browser.newContext();
  const denied = await anonymous.request.get(`${base}/api/attachments/${upload.id}`);
  expect(denied.status()).toBe(401);
  await anonymous.close();
  await checked(
    await contexts[0].request.delete(`${base}/api/messages/${original.id}?everyone=true`, {
      headers: { origin: base },
    }),
  );
  await expect(pages[1].locator('.unsent')).toBeVisible();
  expect(errors).toEqual([]);
  console.log(
    'PASS: live Gmail delivery, registration/code verification, refresh recovery, HTTPS, CSP, secure sessions, two-user WebSockets, and private attachments.',
  );
} finally {
  for (const context of contexts) await context.close();
  await browser.close();
  if (users.length || testEmails.length) {
    if (!users.every((id) => /^[a-f0-9-]{36}$/.test(id)))
      throw new Error('Unexpected test identity');
    const ids = users.map((id) => `'${id}'`).join(',');
    const cid = conversation?.id;
    const statements = [];
    for (const email of testEmails) {
      if (!/^[a-z0-9_+@.]+$/.test(email)) throw new Error('Unexpected test email');
      statements.push(`DELETE FROM verification_challenges WHERE email='${email}';`);
    }
    if (cid && /^[a-f0-9-]{36}$/.test(cid)) {
      const messages = `SELECT id FROM messages WHERE conversation_id='${cid}'`;
      statements.push(
        `DELETE FROM hidden_messages WHERE message_id IN (${messages});`,
        `DELETE FROM reactions WHERE message_id IN (${messages});`,
        `DELETE FROM messages WHERE conversation_id='${cid}';`,
        `DELETE FROM attachment_access WHERE conversation_id='${cid}';`,
        `DELETE FROM members WHERE conversation_id='${cid}';`,
        `DELETE FROM conversations WHERE id='${cid}';`,
      );
    }
    if (users.length)
      statements.push(
        `DELETE FROM attachment_access WHERE attachment_id IN (SELECT id FROM attachments WHERE owner_id IN (${ids}));`,
        `DELETE FROM attachments WHERE owner_id IN (${ids});`,
        `DELETE FROM events WHERE user_id IN (${ids});`,
        `DELETE FROM users WHERE id IN (${ids});`,
      );
    mkdirSync('data', { recursive: true });
    writeFileSync('data/live-verification-cleanup.sql', statements.join('\n'));
    console.log('Prepared cleanup for these verification accounts only.');
  }
}
