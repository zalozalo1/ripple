import { test, expect } from '@playwright/test';
import { localCode } from './mail-helper';

test('production export runs against local FastAPI/D1/DO with CSP and live sockets', async ({
  browser,
}) => {
  const a = await browser.newContext(),
    b = await browser.newContext();
  const alice = await a.newPage(),
    bob = await b.newPage(),
    errors: string[] = [];
  alice.on('pageerror', (e) => errors.push(e.message));
  alice.on('console', (e) => {
    if (
      e.type() === 'error' &&
      /Content Security Policy|Refused to|same key|hydration/i.test(e.text())
    )
      errors.push(e.text());
  });
  const suffix = Date.now();
  const newBob = await b.request.post('http://127.0.0.1:8787/api/auth/register', {
    headers: { origin: 'http://127.0.0.1:8787' },
    data: {
      email: `bob_${suffix}@example.com`,
      username: `bob_${suffix}`,
      name: 'Cloudflare Bob',
      password: 'cloudflare-password-123',
    },
  });
  expect(newBob.status()).toBe(202);
  const verified = await b.request.post('http://127.0.0.1:8787/api/auth/verify-email', {
    headers: { origin: 'http://127.0.0.1:8787' },
    data: {
      verification_token: (await newBob.json()).verification_token,
      code: localCode(`bob_${suffix}@example.com`, true),
    },
  });
  expect(verified.status()).toBe(200);
  const response = await alice.goto('/');
  expect(response?.headers()['content-security-policy']).toContain('sha256-');
  await alice.getByRole('button', { name: 'Make yourself at home' }).click();
  await alice.getByLabel('YOUR NAME', { exact: true }).fill('Cloudflare Alice');
  await alice.getByLabel('USERNAME', { exact: true }).fill(`alice_${suffix}`);
  await alice.getByLabel('EMAIL ADDRESS', { exact: true }).fill(`alice_${suffix}@example.com`);
  await alice.getByLabel('PASSWORD', { exact: true }).fill('cloudflare-password-123');
  await alice.getByRole('button', { name: 'Create your account' }).click();
  await expect(alice.getByRole('heading', { name: 'Check your inbox.' })).toBeVisible();
  await alice
    .getByLabel('VERIFICATION CODE', { exact: true })
    .fill(localCode(`alice_${suffix}@example.com`, true));
  await alice.getByRole('button', { name: 'Verify email', exact: true }).click();
  await alice.getByRole('button', { name: 'I’ve saved my key' }).click();
  await alice.getByRole('button', { name: 'New conversation', exact: true }).click();
  await alice.getByPlaceholder('Find someone by name or username').fill(`bob_${suffix}`);
  await alice.getByRole('button', { name: /Cloudflare Bob/ }).click();
  await alice.getByRole('button', { name: 'Start the conversation', exact: true }).click();
  await expect(alice.getByText('All connected', { exact: true })).toBeVisible();
  await bob.goto('/');
  await bob
    .getByRole('button', { name: /Cloudflare Alice/ })
    .first()
    .click();
  await expect(bob.getByText('All connected', { exact: true })).toBeVisible();
  await alice
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('A real message through the production adapter');
  await alice.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(
    bob
      .locator('.message-bubble')
      .filter({ hasText: 'A real message through the production adapter' }),
  ).toBeVisible();
  await expect(alice.locator('.message-status')).not.toContainText('Sending');
  expect(errors).toEqual([]);
  await a.close();
  await b.close();
});
