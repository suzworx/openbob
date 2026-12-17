/**
 * Bob box control channel v1 + v1.1: a Portal's device page shows what its
 * control service last reported (Remote control), sends each command, streams
 * its logs, and shows its update, diagnostics and recent crashes. The control
 * routes (GET /api/devices/:id/control, .../control/logs, POST
 * .../control/commands) are answered here by page.route to the fixed contract,
 * so the page is checked without a Portal.
 * Leaves data/e2e/screenshots/portal-control-{1440-light,1440-dark,375-light}.png
 * (the section with an update waiting for a tap, a log stream and two crashes)
 * and, for the 27.1 audit, docs/plans/evidence/27.1/update-check-unavailable-1440-light.png
 * (the Updates block when the check could not run).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ok, test } from './fixtures.ts';
import { pairFakeCardputer } from './support/fake-cardputer.ts';
import { E2E_API_PORT, E2E_DATA, FOUND_BASE_URL, REPO_ROOT } from './stack.ts';

/** A stand-in for the Portal's screen: the real route carries JPEGs, so the fake frame is one. */
const PHOTO = readFileSync(new URL('../../api/assets/pictures/fox.jpg', import.meta.url));

const NAME = 'Living room Bob';
const STATUS = {
  app_version: '0.1.0',
  version_code: 1,
  bob_in_front: true,
  screen_on: true,
  volume: 4,
  battery: { percent: 100, charging: true },
  permissions: { mic: 'granted', camera: 'granted' },
  wifi: { rssi_dbm: -55, level: 3 },
};
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const LINES = [
  'I BobBox: control connected',
  'I BobBox: wake word armed (hey bob)',
  'D BoxController: volume 4 of 10',
  'I UpdateChecker: 0.2.0 (4) verified, prompt shown',
  'W AudioIn: mic level low for 3 s',
  'I BobBox: status sent',
].map((text, index) => ({ seq: index + 1, text: `11-26 22:31:${String(40 + index).padStart(2, '0')}.316 ${text}` }));

/** One update report; `ready` is the contract's example, `unavailable` a check that could not run (U7). */
function updateReport(state: 'ready' | 'unavailable'): Record<string, unknown> {
  return state === 'ready'
    ? { state, current_version_code: 1, target_version_code: 4, target_version_name: '0.2.0', progress: 100, error: null }
    : { state, current_version_code: 1, target_version_code: null, target_version_name: null, progress: null, error: null };
}

/** Answers the control routes for one device; returns the command bodies it received. */
async function fakeControl(page: Page, deviceId: string, updateState: 'ready' | 'unavailable' = 'ready'): Promise<unknown[]> {
  const sent: unknown[] = [];
  let streaming = false;
  await page.route(`**/api/devices/${deviceId}/control`, (route) => route.fulfill({
    json: {
      online: true,
      last_seen: ago(20_000),
      status: STATUS,
      update: updateReport(updateState),
      crashes: [
        { at: ago(12 * 60_000), process: 'ui', exception: 'IllegalStateException', frame: 'org.openbob.box.BoxController.dispatch:240' },
        { at: ago(26 * 3_600_000), process: 'control', exception: 'SocketTimeoutException', frame: '' },
      ],
      diagnostics: { received_at: ago(5 * 60_000), bytes: 49_152 },
      logs: { streaming },
      // Row 15.2: the mirror is on for the shots; its frame comes from the route below.
      mirror: { active: true, fps: 2 },
    },
  }));
  await page.route(`**/api/devices/${deviceId}/mirror/frame`, (route) => route.fulfill({
    status: 200, contentType: 'image/jpeg', headers: { ETag: '"1"', 'Cache-Control': 'no-store' }, body: PHOTO,
  }));
  await page.route(`**/api/devices/${deviceId}/control/logs?after=*`, (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get('after'));
    const lines = LINES.filter((line) => line.seq > after);
    return route.fulfill({ json: { lines, streaming, next: LINES.length } });
  });
  await page.route(`**/api/devices/${deviceId}/control/commands`, (route) => {
    const body = route.request().postDataJSON() as { name: string };
    sent.push(body);
    if (body.name === 'logs_start') streaming = true;
    if (body.name === 'take_selfie') return route.fulfill({ json: { ok: false, error: { code: 'no_private_chat', message: 'x' } } });
    return route.fulfill({ json: { ok: true, result: body.name === 'ping' ? { uptime_s: 42 } : {}, ms: 87 } });
  });
  return sent;
}

test.describe('Devices page: Remote control', () => {
  test.skip(Boolean(FOUND_BASE_URL), 'the fake device pairs only to the suite API');

  test('shows the control status, update, logs, diagnostics and crashes, and sends commands', async ({ page, api, cleanup }, info) => {
    const paired = await pairFakeCardputer(E2E_API_PORT, async (userCode) => {
      const lookup = await api.post('/api/pair/lookup', { data: { user_code: userCode } });
      await ok('pair lookup', lookup);
      const { pairing_id } = (await lookup.json()) as { pairing_id: string };
      await ok('pair approve', await api.post('/api/pair/approve', { data: { pairing_id, name: NAME } }));
    }, 'PortalGo');
    cleanup(async () => ok('revoke device', await api.delete(`/api/devices/${paired.deviceId}`)));
    const sent = await fakeControl(page, paired.deviceId);

    await page.goto(`/devices/${paired.deviceId}`);
    const main = page.getByRole('main');
    const heading = main.getByRole('heading', { level: 2, name: 'Remote control' });
    await expect(heading).toBeVisible();
    await expect(main.getByText('In front', { exact: true })).toBeVisible();
    await expect(main.getByText('Good · -55 dBm', { exact: true })).toBeVisible();
    await expect(main.getByText('Ready: waiting for a tap on the Portal', { exact: true })).toBeVisible();
    await expect(main.getByText('0.2.0 (4)', { exact: true })).toBeVisible();
    await expect(main.getByRole('list', { name: 'Recent crashes' }).getByRole('listitem')).toHaveCount(2);
    await expect(main.getByRole('button', { name: 'Download diagnostics' })).toBeVisible();
    // Row 15.2: the live mirror block, with the frame the box posts.
    const mirrorHeading = main.getByRole('heading', { level: 3, name: 'Mirror' });
    await expect(mirrorHeading).toBeVisible();
    await expect(main.getByText("A live picture of Bob's screen, 2 frames a second. The camera preview is blacked out on the box.")).toBeVisible();
    await expect(main.getByRole('img', { name: "Bob's screen, live" })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Start mirror' })).toBeDisabled();
    await expect(main.getByRole('button', { name: 'Stop mirror' })).toBeEnabled();

    const toasts = page.getByRole('region', { name: 'Notifications' });
    await main.getByRole('button', { name: 'Start logs' }).click();
    await expect(toasts.getByText(`${NAME} is sending its logs.`)).toBeVisible();
    await expect(main.getByText('Streaming. New lines show up every 2 seconds.', { exact: true })).toBeVisible();
    await expect(main.getByTestId('bob-log').locator('[data-line]')).toHaveCount(LINES.length);

    // The whole section once the toast has gone, in a viewport tall enough to hold it.
    if (info.project.name === 'desktop-1280') {
      const section = heading.locator('xpath=ancestor::*[contains(@class, "astryx-section")][1]');
      const shot = async (name: string, width: number, height: number): Promise<void> => {
        await page.setViewportSize({ width, height });
        await heading.evaluate((node) => node.scrollIntoView({ block: 'start' }));
        await section.screenshot({ path: join(E2E_DATA, 'screenshots', `portal-control-${name}.png`), animations: 'disabled' });
      };
      await expect(toasts.getByText(`${NAME} is sending its logs.`)).toBeHidden({ timeout: 15_000 });
      await shot('1440-light', 1440, 2_200);
      await mirrorHeading.locator('xpath=ancestor::div[1]').screenshot({
        path: join(E2E_DATA, 'screenshots', 'mirror-1440-light.png'), animations: 'disabled',
      });
      await page.emulateMedia({ colorScheme: 'dark' });
      await shot('1440-dark', 1440, 2_200);
      await mirrorHeading.locator('xpath=ancestor::div[1]').screenshot({
        path: join(E2E_DATA, 'screenshots', 'mirror-1440-dark.png'), animations: 'disabled',
      });
      await page.emulateMedia({ colorScheme: 'light' });
      await shot('375-light', 375, 3_600);
      await page.setViewportSize({ width: 1280, height: 720 });
    }

    await main.getByRole('button', { name: 'Ping' }).click();
    await expect(toasts.getByText(`${NAME} answered in 87 ms.`)).toBeVisible();
    await main.getByRole('button', { name: 'Take a selfie' }).click();
    await expect(toasts.getByText(`Switch ${NAME} to your private chat to take a selfie.`)).toBeVisible();
    expect(sent).toEqual([
      { name: 'logs_start', args: { max_seconds: 300, max_bytes: 262_144 } },
      { name: 'ping', args: {} },
      { name: 'take_selfie', args: {} },
    ]);
  });

  // U7: a check that could not run (the release source is not set up) is never "Up to date". The Updates block is shot
  // for the 27.1 audit; nothing in the markup changes, only the faked update state.
  test('an unavailable update check never reads "Up to date"', async ({ page, api, cleanup }, info) => {
    const paired = await pairFakeCardputer(E2E_API_PORT, async (userCode) => {
      const lookup = await api.post('/api/pair/lookup', { data: { user_code: userCode } });
      await ok('pair lookup', lookup);
      const { pairing_id } = (await lookup.json()) as { pairing_id: string };
      await ok('pair approve', await api.post('/api/pair/approve', { data: { pairing_id, name: NAME } }));
    }, 'PortalGo');
    cleanup(async () => ok('revoke device', await api.delete(`/api/devices/${paired.deviceId}`)));
    await fakeControl(page, paired.deviceId, 'unavailable');

    await page.goto(`/devices/${paired.deviceId}`);
    const main = page.getByRole('main');
    const heading = main.getByRole('heading', { level: 3, name: 'Updates' });
    await expect(heading).toBeVisible();
    await expect(main.getByText('Update check unavailable', { exact: true })).toBeVisible();
    await expect(main.getByText('Up to date', { exact: true })).toHaveCount(0);
    await expect(main.getByText('0.1.0 (1)', { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Check now' })).toBeVisible();

    if (info.project.name === 'desktop-1280') {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: 'light' });
      await heading.evaluate((node) => node.scrollIntoView({ block: 'start' }));
      // The whole Updates block (its VStack): the heading, Installed, Update and Check now.
      await heading.locator('xpath=ancestor::div[1]').screenshot({
        path: join(REPO_ROOT, 'docs', 'plans', 'evidence', '27.1', 'update-check-unavailable-1440-light.png'),
        animations: 'disabled',
      });
    }
  });
});
