import { test, expect, type Browser, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const base = process.env.RIPPLE_CALL_TEST_URL || 'http://127.0.0.1:3000';
const api = base.includes(':3000') ? 'http://127.0.0.1:8000' : base;
const accounts = process.env.RIPPLE_CALL_TEST_ACCOUNTS
  ? (JSON.parse(readFileSync(process.env.RIPPLE_CALL_TEST_ACCOUNTS, 'utf8')) as Record<
      string,
      { username: string; password: string; id: string }
    >)
  : null;
if (
  base.startsWith('https:') &&
  (!accounts || Object.values(accounts).some((a) => !a.username.startsWith('call_')))
)
  throw new Error('Production tests require isolated call_ accounts in RIPPLE_CALL_TEST_ACCOUNTS.');
async function login(browser: Browser, handle: string) {
  const context = await browser.newContext({ permissions: ['microphone', 'camera'] });
  await context.addInitScript(() => {
    const runtime = window as unknown as { __callPeers: RTCPeerConnection[] };
    runtime.__callPeers = [];
    const Original = window.RTCPeerConnection;
    window.RTCPeerConnection = new Proxy(Original, {
      construct(target, args) {
        const pc = Reflect.construct(target, args) as RTCPeerConnection;
        runtime.__callPeers.push(pc);
        return pc;
      },
    });
  });
  const page = await context.newPage();
  await page.goto(base);
  await page
    .getByRole('textbox', { name: 'EMAIL OR USERNAME' })
    .fill(accounts?.[handle]?.username || handle);
  await page
    .getByLabel('PASSWORD', { exact: true })
    .fill(accounts?.[handle]?.password || 'Ripple-demo-2026!');
  await page.getByRole('button', { name: 'Let’s talk' }).click();
  await expect(page.getByRole('heading', { name: 'Messages.', exact: true })).toBeVisible();
  await releaseCalls(context);
  const person = await (await context.request.get(api + '/api/me')).json();
  return { context, page, person };
}
async function releaseCalls(context: import('@playwright/test').BrowserContext) {
  const own = await (await context.request.get(api + '/api/me')).json();
  const rooms = await (await context.request.get(api + '/api/calls')).json();
  for (const room of rooms.calls || []) {
    const p = room.participants.find(
      (p: { user_id: string; state: string }) => p.user_id === own.id && p.state === 'joined',
    );
    if (p)
      await context.request.post(`${api}/api/calls/${room.id}/leave`, {
        headers: { origin: base },
        data: { client_id: p.client_id },
      });
  }
}
async function connected(page: Page, peers = 1) {
  const audio = page.locator('audio[data-call-audio]');
  await expect(audio).toHaveCount(peers);
  await expect
    .poll(
      async () =>
        audio.evaluateAll((nodes) =>
          nodes.every((n) => Number(n.getAttribute('data-received-bytes')) > 100),
        ),
      { timeout: 35_000 },
    )
    .toBe(true);
  const enable = page.getByRole('button', { name: 'Enable call audio', exact: true });
  if (await enable.isVisible()) await enable.click();
  await expect
    .poll(
      () =>
        audio.evaluateAll((nodes) =>
          nodes.every(
            (n) => !(n as HTMLAudioElement).paused && (n as HTMLAudioElement).currentTime > 0,
          ),
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
  expect(
    await page.evaluate(() =>
      (window as unknown as { __callPeers: RTCPeerConnection[] }).__callPeers
        .filter((p) => p.connectionState === 'connected')
        .every((p) => p.getTransceivers().length === 4),
    ),
  ).toBe(true);
}

test('real two-way audio, camera switching, native screen sharing, minimize, recovery and call history', async ({
  browser,
}) => {
  const a = await login(browser, 'alex'),
    b = await login(browser, 'jamie');
  try {
    const direct = await a.context.request.post(api + '/api/conversations', {
      headers: { origin: base },
      data: { user_ids: [b.person.id] },
    });
    expect(direct.status()).toBe(201);
    await a.page.reload();
    await a.page
      .getByRole('button', { name: /Jamie Chen/ })
      .first()
      .click();
    await a.page.getByRole('button', { name: 'Start voice call', exact: true }).click();
    await expect(b.page.getByRole('dialog', { name: 'Incoming call' })).toBeVisible();
    await b.page.getByRole('button', { name: 'Accept call' }).click();
    await connected(a.page);
    await connected(b.page);
    await a.page.getByRole('button', { name: 'Mute microphone', exact: true }).click();
    await expect(
      a.page.getByRole('button', { name: 'Unmute microphone', exact: true }),
    ).toBeVisible();
    await a.page.getByRole('button', { name: 'Unmute microphone', exact: true }).click();
    await a.page.getByRole('button', { name: 'Turn camera on', exact: true }).click();
    const camera = b.page.getByLabel('Alex Morgan camera', { exact: true });
    await expect(camera).toBeVisible();
    await expect
      .poll(
        () =>
          camera.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(5);
    await a.page.getByRole('button', { name: 'Call device settings' }).click();
    await expect(a.page.getByLabel('Call microphone', { exact: true })).toBeVisible();
    await a.page.getByLabel('Call microphone', { exact: true }).selectOption('default');
    await a.page.getByRole('button', { name: 'Call device settings' }).click();
    await a.page.getByRole('button', { name: 'Share screen', exact: true }).click();
    const screen = b.page.getByLabel('Alex Morgan shared screen', { exact: true });
    await expect(screen).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() =>
        screen.evaluate((v: HTMLVideoElement) => v.getVideoPlaybackQuality().totalVideoFrames),
      )
      .toBeGreaterThan(3);
    await a.page.screenshot({ path: 'docs/call-screen-sharing.png' });
    await a.page.getByRole('button', { name: 'Stop sharing screen', exact: true }).click();
    await expect(screen).toHaveCount(0);
    await a.page.getByRole('button', { name: 'Turn camera off', exact: true }).click();
    await expect(camera).toHaveCount(0);
    await a.page.getByRole('button', { name: 'Minimize call' }).click();
    await a.page
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill('Messaging during a real call');
    await a.page.getByRole('button', { name: 'Send message', exact: true }).click();
    await a.page.getByRole('button', { name: 'Expand call' }).click();
    await a.context.setOffline(true);
    await a.page.waitForTimeout(2500);
    await a.context.setOffline(false);
    const retry = a.page.getByRole('button', { name: 'Retry call connection' });
    if (await retry.isVisible()) await retry.click();
    await connected(a.page);
    await a.page.getByRole('button', { name: 'End call', exact: true }).click();
    await expect(b.page.getByRole('region', { name: 'Active call' })).toHaveCount(0);
    await expect(
      a.page.locator('.call-history').filter({ hasText: 'Completed voice call' }).last(),
    ).toBeVisible();
    await a.page.getByRole('button', { name: 'Start video call', exact: true }).click();
    await b.page.getByRole('button', { name: 'Decline', exact: true }).click();
    await expect(a.page.getByRole('region', { name: 'Active call' })).toHaveCount(0);
    await expect(
      a.page.locator('.call-history').filter({ hasText: 'Declined video call' }).last(),
    ).toBeVisible();
  } finally {
    await releaseCalls(a.context).catch(() => {});
    await releaseCalls(b.context).catch(() => {});
    await a.context.close();
    await b.context.close();
  }
});

test('three users exchange real group media and the call continues after its creator leaves', async ({
  browser,
}) => {
  const people = await Promise.all(['alex', 'jamie', 'sofia'].map((name) => login(browser, name)));
  const [a, b, c] = people;
  try {
    const title = `Call circle ${Date.now()}`;
    const cid = (
      await (
        await a.context.request.post(api + '/api/conversations', {
          headers: { origin: base },
          data: { kind: 'group', name: title, user_ids: [b.person.id, c.person.id] },
        })
      ).json()
    ).id;
    await a.page.reload();
    await a.page
      .getByRole('button', { name: new RegExp(title) })
      .first()
      .click();
    await a.page.getByRole('button', { name: 'Start video call', exact: true }).click();
    await b.page.getByRole('button', { name: 'Accept call' }).click();
    await c.page.getByRole('button', { name: 'Accept call' }).click();
    await Promise.all(people.map((p) => connected(p.page, 2)));
    await a.page.screenshot({ path: 'docs/call-group.png' });
    await c.page.setViewportSize({ width: 390, height: 844 });
    expect(await c.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await a.page.getByRole('button', { name: 'Leave call', exact: true }).click();
    await connected(b.page);
    await connected(c.page);
    await b.page.getByRole('button', { name: 'Leave call', exact: true }).click();
    await expect(c.page.getByRole('region', { name: 'Active call' })).toHaveCount(0);
    expect(cid).toBeTruthy();
  } finally {
    for (const p of people) {
      await releaseCalls(p.context);
      await p.context.close();
    }
  }
});
