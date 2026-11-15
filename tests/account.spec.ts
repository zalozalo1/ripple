import { test, expect } from '@playwright/test';
import { localCode } from './mail-helper';

test('registration verifies email, survives refresh, and provides a recovery key', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Make yourself at home' }).click();
  const handle = `test_${Date.now()}`;
  await page.getByLabel('YOUR NAME', { exact: true }).fill('Test Person');
  await page.getByLabel('USERNAME', { exact: true }).fill(handle);
  await page.getByLabel('EMAIL ADDRESS', { exact: true }).fill(`${handle}@example.com`);
  await page.getByLabel('PASSWORD', { exact: true }).fill('first-secure-password');
  await page.getByRole('button', { name: 'Create your account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox.' })).toBeVisible();
  await page.reload();
  await page
    .getByLabel('VERIFICATION CODE', { exact: true })
    .fill(localCode(`${handle}@example.com`));
  await page.getByRole('button', { name: 'Verify email', exact: true }).click();
  const key = await page.locator('.recovery-code').textContent();
  expect(key?.length).toBeGreaterThan(30);
  await page.getByRole('button', { name: 'I’ve saved my key' }).click();
  await expect(page.getByRole('heading', { name: 'Messages.', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByLabel('EMAIL ADDRESS', { exact: true }).fill(`${handle}@example.com`);
  await page.getByLabel('YOUR RECOVERY KEY', { exact: true }).fill(key!);
  await page.getByLabel('PASSWORD', { exact: true }).fill('replacement-secure-password');
  await page.getByRole('button', { name: 'Update password', exact: true }).click();
  await expect(page.locator('.recovery-code')).not.toHaveText(key!);
  await page.getByRole('button', { name: 'I’ve saved my key' }).click();
  await page.getByRole('textbox', { name: 'EMAIL OR USERNAME' }).fill(handle);
  await page.getByLabel('PASSWORD', { exact: true }).fill('replacement-secure-password');
  await page.getByRole('button', { name: 'Let’s talk' }).click();
  await expect(page.getByRole('heading', { name: 'Messages.', exact: true })).toBeVisible();
});

test('group creation, file sharing, and search use the backend', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'EMAIL OR USERNAME' }).fill('mia');
  await page.getByLabel('PASSWORD', { exact: true }).fill('Ripple-demo-2026!');
  await page.getByRole('button', { name: 'Let’s talk' }).click();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Group chat', exact: true }).click();
  const name = `A good circle ${Date.now()}`;
  await page.getByLabel('GROUP NAME', { exact: true }).fill(name);
  await page.getByRole('button', { name: /Leo Bennett/ }).click();
  await page.getByRole('button', { name: /Oliver Park/ }).click();
  await page.getByRole('button', { name: 'Start the conversation', exact: true }).click();
  await expect(page.locator('.chat-heading-button')).toContainText(name);
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'our-plan.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('A real file shared through the actual API'),
    });
  await expect(page.getByText('our-plan.txt', { exact: true }).first()).toBeVisible();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Our little weekend plan');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.locator('.file-attachment')).toContainText('our-plan.txt');
  await page.getByRole('button', { name: 'Search this conversation', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search messages', exact: true }).fill('weekend');
  await expect(page.locator('.search-results')).toContainText('Our little weekend plan');
  await page.locator('.search-results button').first().click();
  await expect(page.locator('.message-row.highlight')).toBeVisible();
});

test('two tabs keep distinct offline sends in a shared transactional outbox', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('textbox', { name: 'EMAIL OR USERNAME' }).fill('leo');
  await page.getByLabel('PASSWORD', { exact: true }).fill('Ripple-demo-2026!');
  await page.getByRole('button', { name: 'Let’s talk' }).click();
  await page
    .getByRole('button', { name: /The little studio/ })
    .first()
    .click();
  const tab = await context.newPage();
  await tab.goto('/');
  await tab
    .getByRole('button', { name: /The little studio/ })
    .first()
    .click();
  await context.setOffline(true);
  const id = Date.now();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Tab one ${id}`);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await tab.getByRole('textbox', { name: 'Message', exact: true }).fill(`Tab two ${id}`);
  await tab.getByRole('button', { name: 'Send message', exact: true }).click();
  await context.setOffline(false);
  await expect(page.locator('.message-bubble').filter({ hasText: `Tab two ${id}` })).toBeVisible({
    timeout: 30_000,
  });
  await expect(tab.locator('.message-bubble').filter({ hasText: `Tab one ${id}` })).toBeVisible({
    timeout: 30_000,
  });
  await page.reload();
  await page
    .getByRole('button', { name: /The little studio/ })
    .first()
    .click();
  await expect(page.locator('.message-bubble').filter({ hasText: `Tab one ${id}` })).toHaveCount(1);
  await expect(page.locator('.message-bubble').filter({ hasText: `Tab two ${id}` })).toHaveCount(1);
  await context.close();
});

test('an expired session preserves its queued message until sign-in', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('textbox', { name: 'EMAIL OR USERNAME' }).fill('leo');
  await page.getByLabel('PASSWORD', { exact: true }).fill('Ripple-demo-2026!');
  await page.getByRole('button', { name: 'Let’s talk' }).click();
  await page
    .getByRole('button', { name: /The little studio/ })
    .first()
    .click();
  await context.request.post('http://127.0.0.1:8000/api/auth/logout', {
    headers: { origin: 'http://127.0.0.1:3000' },
  });
  const text = `Saved through sign-in ${Date.now()}`;
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Let’s talk' })).toBeVisible();
  await page.getByRole('textbox', { name: 'EMAIL OR USERNAME' }).fill('leo');
  await page.getByLabel('PASSWORD', { exact: true }).fill('Ripple-demo-2026!');
  await page.getByRole('button', { name: 'Let’s talk' }).click();
  await page
    .getByRole('button', { name: /The little studio/ })
    .first()
    .click();
  await expect(page.locator('.message-bubble').filter({ hasText: text })).toHaveCount(1);
  await expect(
    page.locator('.message-row').filter({ hasText: text }).locator('.message-status'),
  ).not.toContainText('Sending');
  await context.close();
});
