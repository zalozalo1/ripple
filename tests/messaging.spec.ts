import { test, expect, type Page } from '@playwright/test';

async function login(page: Page, username: string) {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'EMAIL OR USERNAME' }).fill(username);
  await page.getByLabel('PASSWORD', { exact: true }).fill('Ripple-demo-2026!');
  await page.getByRole('button', { name: 'Let’s talk' }).click();
  await expect(page.getByRole('heading', { name: 'Messages.', exact: true })).toBeVisible();
  await expect(page.getByText('All connected', { exact: true })).toBeVisible();
}

test('two users exchange live messages, reactions, replies, edits, and unsends', async ({
  browser,
}) => {
  const a = await browser.newContext(),
    b = await browser.newContext();
  const alice = await a.newPage(),
    bob = await b.newPage();
  const errors: string[] = [];
  alice.on('pageerror', (e) => errors.push(e.message));
  bob.on('pageerror', (e) => errors.push(e.message));
  alice.on('console', (e) => {
    if (e.type() === 'error' && /same key|hydration|Cannot update|maximum update/i.test(e.text()))
      errors.push(e.text());
  });
  await login(alice, 'alex');
  await login(bob, 'jamie');
  await alice
    .getByRole('button', { name: /Jamie Chen/ })
    .first()
    .click();
  await bob
    .getByRole('button', { name: /Alex Morgan/ })
    .first()
    .click();
  await alice.getByRole('button', { name: 'Close conversation information' }).click();
  await bob.getByRole('button', { name: 'Close conversation information' }).click();
  const text = `Live hello ${Date.now()}`;
  await alice.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await alice.getByRole('button', { name: 'Send message', exact: true }).click();
  const incoming = bob.locator('.message-row').filter({ hasText: text });
  await expect(incoming).toBeVisible();
  await incoming.hover();
  await incoming.getByRole('button', { name: 'React to message', exact: true }).click();
  await incoming.getByRole('button', { name: 'React ❤️', exact: true }).click();
  const outgoing = alice.locator('.message-row.mine').filter({ hasText: text });
  await expect(outgoing.locator('.message-reactions')).toContainText('❤️');
  await incoming.hover();
  await incoming.getByRole('button', { name: 'Reply to message', exact: true }).click();
  await bob
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('A reply from another real session');
  await bob.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(alice.locator('.reply-preview').filter({ hasText: text })).toBeVisible();
  await outgoing.hover();
  await outgoing.getByRole('button', { name: 'Message actions', exact: true }).click();
  await outgoing.getByRole('button', { name: 'Edit message', exact: true }).click();
  await alice.getByRole('textbox', { name: 'Message', exact: true }).fill(text + ' edited');
  await alice.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(bob.locator('.message-bubble').filter({ hasText: text + ' edited' })).toBeVisible();
  await outgoing.hover();
  await outgoing.getByRole('button', { name: 'Message actions', exact: true }).click();
  await outgoing.getByRole('button', { name: 'Unsend for everyone', exact: true }).click();
  await alice.getByRole('button', { name: 'Yes, go ahead' }).click();
  await expect(bob.locator('.unsent').last()).toBeVisible();
  expect(errors).toEqual([]);
  await a.close();
  await b.close();
});

test('offline outbox survives reload and sends once after reconnect', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, 'alex');
  await page
    .getByRole('button', { name: /Jamie Chen/ })
    .first()
    .click();
  await context.setOffline(true);
  const text = `Offline hello ${Date.now()}`;
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.locator('.message-row').filter({ hasText: text })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<boolean>((resolve, reject) => {
            const request = indexedDB.open('ripple-outbox', 1);
            request.onsuccess = () => {
              const rows = request.result.transaction('messages').objectStore('messages').getAll();
              rows.onsuccess = () =>
                resolve(rows.result.some((m) => m.text.startsWith('Offline hello')));
              rows.onerror = () => reject(rows.error);
            };
          }),
      ),
    )
    .toBeTruthy();
  await context.setOffline(false);
  await expect(
    page.locator('.message-row').filter({ hasText: text }).locator('.message-status'),
  ).not.toContainText('Sending', { timeout: 20_000 });
  await page.reload();
  await page
    .getByRole('button', { name: /Jamie Chen/ })
    .first()
    .click();
  await expect(page.locator('.message-bubble').filter({ hasText: text })).toHaveCount(1);
  await context.close();
});

test('desktop and mobile layouts have no horizontal overflow', async ({ browser }) => {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await desktop.goto('/');
  await desktop.screenshot({ path: 'docs/auth-desktop.png', fullPage: true });
  await login(desktop, 'alex');
  await desktop
    .getByRole('button', { name: /The weekend people/ })
    .first()
    .click();
  await desktop.screenshot({ path: 'docs/app-desktop.png', fullPage: true });
  expect(
    await desktop.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBeTruthy();
  await desktop.getByRole('button', { name: 'Switch to dark mode' }).click();
  await desktop.screenshot({ path: 'docs/app-dark.png', fullPage: true });
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await login(mobile, 'sofia');
  await mobile.screenshot({ path: 'docs/app-mobile-inbox.png', fullPage: true });
  await mobile
    .getByRole('button', { name: /The weekend people/ })
    .first()
    .click();
  const closeInfo = mobile.getByRole('button', { name: 'Close conversation information' });
  if (await closeInfo.isVisible()) await closeInfo.click();
  await mobile.screenshot({ path: 'docs/app-mobile-chat.png', fullPage: true });
  expect(
    await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBeTruthy();
  await expect(mobile.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await mobile.getByRole('button', { name: 'Back to conversations' }).click();
  await expect(mobile.getByRole('heading', { name: 'Messages.', exact: true })).toBeVisible();
  await desktop.close();
  await mobile.close();
});
