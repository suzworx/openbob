/**
 * Phase C web evidence (unit C-web-shots): the device page of a Bob OS box,
 * Remote control (Home, Back, Quick settings) and each Bob OS settings group,
 * in light and dark at the project's width (1280 or 390). The device list and
 * control routes are answered by page.route, so no Portal is needed; the
 * device is a fake PortalGo paired to the suite API.
 * Leaves docs/plans/evidence/C-web/<width>-<scheme>-<part>.png.
 */
import { join } from 'node:path';
import type { Locator, Page, Route } from '@playwright/test';
import type { OsSettings } from '../src/features/devices/devices-api';
import { expect, ok, test } from './fixtures.ts';
import { pairFakeCardputer } from './support/fake-cardputer.ts';
import { E2E_API_PORT, FOUND_BASE_URL, REPO_ROOT } from './stack.ts';

const NAME = 'Living room Bob';
const OUT = join(REPO_ROOT, 'docs', 'plans', 'evidence', 'C-web');
const OS_SETTINGS = {
  notification_privacy: 'auto',
  personality: 'cheerful',
  mic_off: false,
  silent: false,
  ambient: { enabled: true, start_after_s: 300, slide_s: 15, kinds: ['photos', 'tasks', 'calendar'] },
  ambient_photos: 'selfies',
};

/**
 * Makes the paired device an online Bob OS box in GET /api/devices; `micOff` turns its mic off;
 * `stoppedAtBox` is when the person at the box tapped Stop (row 15.4), or null.
 */
async function fakeBobOs(page: Page, deviceId: string, micOff: boolean, stoppedAtBox: string | null = null, os: Partial<OsSettings> = {}): Promise<void> {
  await page.unrouteAll({ behavior: 'wait' }); // let an in-flight devices fetch finish, or its response is disposed mid-read
  await page.route('**/api/devices', async (route) => {
    try {
      await fulfillBobOs(route, deviceId, micOff, os);
    } catch {
      // A reload, the next goto or teardown disposed the response mid-read; the request is gone, so let it pass.
      await route.continue().catch(() => undefined);
    }
  });
  await routeControl(page, deviceId, stoppedAtBox);
}

/** Answers GET /api/devices with the real list, the paired device turned into an online Bob OS box. */
async function fulfillBobOs(route: Route, deviceId: string, micOff: boolean, os: Partial<OsSettings>): Promise<void> {
  const response = await route.fetch();
  const body = (await response.json()) as { devices: Record<string, unknown>[] };
  body.devices = body.devices.map((device) => device.id !== deviceId ? device : {
    ...device,
    connected: true,
    settings_supported: true,
    ring_settings_supported: true,
    wake_word_supported: true,
    pending: false,
    settings: { ...(device.settings as object), mode: 'wake', wake_word: 'bob' },
    live: { connected: true, battery_pct: 100, charging: true, fw_version: '0.2.0' },
    os_settings: { ...OS_SETTINGS, mic_off: micOff, ...os },
  });
  await route.fulfill({ response, json: body });
}

/** Answers the device's control route: an online box, idle, `stoppedAtBox` as in fakeBobOs. */
async function routeControl(page: Page, deviceId: string, stoppedAtBox: string | null): Promise<void> {
  await page.route(`**/api/devices/${deviceId}/control`, (route) => route.fulfill({
    json: {
      online: true,
      last_seen: new Date(Date.now() - 20_000).toISOString(),
      status: {
        app_version: '0.2.0', version_code: 4, bob_in_front: true, screen_on: true, volume: 4,
        battery: { percent: 100, charging: true }, permissions: { mic: 'granted', camera: 'granted' },
        wifi: { rssi_dbm: -55, level: 3 },
      },
      update: { state: 'idle', current_version_code: 4, target_version_code: null, target_version_name: null, progress: 0, error: null },
      crashes: [],
      diagnostics: null,
      logs: { streaming: false },
      remote: { active: false, stopped_at_box: stoppedAtBox },
    },
  }));
}

/** The guest line in guest mode; otherwise the clash warning, an owner's phrase Token and the cap-of-five warning. */
async function expectVoicePhrasesState(main: Locator, guest: boolean): Promise<void> {
  if (guest) {
    await expect(main.getByText(`A guest is using ${NAME}, so only guest phrases show.`)).toBeVisible();
    return;
  }
  await main.getByRole('textbox', { name: 'Another way to say it, for Home' }).fill('volume');
  await expect(main.getByText('That one already goes to Volume.')).toBeVisible();
  await expect(main.getByRole('button', { name: /take me home/ })).toBeVisible();
  await expect(main.getByText("You've added 5 already. Remove one to add another.")).toBeVisible();
}

/** Screenshots the Section around heading in a viewport tall enough to hold it (content past the fold paints blank). */
async function shotTallSection(page: Page, heading: Locator, width: number, path: string): Promise<void> {
  const viewport = page.viewportSize() ?? { width, height: 720 };
  await page.setViewportSize({ width, height: 2_400 });
  const section = heading.locator('xpath=ancestor::*[contains(@class, "astryx-section")][1]');
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path, animations: 'disabled' });
  await page.setViewportSize(viewport);
}

test.describe('Devices page: Bob OS shots @evidence', () => {
  test.skip(Boolean(FOUND_BASE_URL), 'the fake device pairs only to the suite API');

  test('Remote control and the Bob OS settings groups, light and dark', async ({ page, api, cleanup }, info) => {
    test.setTimeout(180_000);
    const width = info.project.name === 'mobile-390' ? 390 : 1280;
    const paired = await pairFakeCardputer(E2E_API_PORT, async (userCode) => {
      const lookup = await api.post('/api/pair/lookup', { data: { user_code: userCode } });
      await ok('pair lookup', lookup);
      const { pairing_id } = (await lookup.json()) as { pairing_id: string };
      await ok('pair approve', await api.post('/api/pair/approve', { data: { pairing_id, name: NAME } }));
    }, 'PortalGo');
    cleanup(async () => ok('revoke device', await api.delete(`/api/devices/${paired.deviceId}`)));
    const main = page.getByRole('main');
    const shot = async (target: Locator, part: string, scheme: string): Promise<void> => {
      await target.scrollIntoViewIfNeeded();
      await target.screenshot({ path: join(OUT, `${width}-${scheme}-${part}.png`), animations: 'disabled' });
    };
    const groups = (): Locator => main.getByRole('button', { name: /^Listening/ }).locator('xpath=ancestor::*[.//button[starts-with(normalize-space(.), "Sound")]][1]');
    const open = async (name: string): Promise<void> => {
      const trigger = main.getByRole('button', { name: new RegExp(`^${name}`) });
      if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    };

    const shotListeningOptions = async (scheme: string): Promise<void> => {
      await main.getByRole('combobox', { name: 'Listening mode' }).click();
      const options = page.getByRole('listbox');
      await expect(options.getByRole('option', { name: 'Silent' })).toBeVisible();
      await options.screenshot({ path: join(OUT, `${width}-${scheme}-listening-options.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
    };
    const shotGroup = async (name: string, part: string, scheme: string): Promise<void> => {
      await open(name);
      if (part === 'personality') await expect(main.getByText('How Bob talks')).toBeVisible();
      await shot(groups(), part, scheme);
      if (part === 'listening') await shotListeningOptions(scheme);
    };
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await fakeBobOs(page, paired.deviceId, false);
      await page.goto(`/devices/${paired.deviceId}`);
      const remote = main.getByRole('heading', { level: 2, name: 'Remote control' });
      await expect(remote).toBeVisible();
      for (const label of ['Home', 'Back', 'Quick settings']) await expect(main.getByRole('button', { name: label, exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // A viewport tall enough to hold the whole section (content past the fold paints blank).
      const viewport = page.viewportSize() ?? { width, height: 720 };
      await page.setViewportSize({ width, height: 2_400 });
      await shot(remote.locator('xpath=ancestor::*[contains(@class, "astryx-section")][1]'), 'remote-control', scheme);
      await page.setViewportSize(viewport);

      for (const [name, part] of [['Listening', 'listening'], ['Personality', 'personality'], ['Notifications', 'notifications'], ['Slideshow', 'slideshow']] as const) {
        await shotGroup(name, part, scheme);
      }

      await fakeBobOs(page, paired.deviceId, true);
      await page.reload();
      await open('Listening');
      await expect(main.getByText('Turn the mic back on at Bob.').first()).toBeVisible();
      await shot(groups(), 'listening-mic-off', scheme);
    }

    // Row 15.4: 30 s after Stop at the box, the commands wait out the 2 minutes (light only).
    await page.emulateMedia({ colorScheme: 'light' });
    await fakeBobOs(page, paired.deviceId, false, new Date(Date.now() - 30_000).toISOString());
    await page.goto(`/devices/${paired.deviceId}`);
    const remote = main.getByRole('heading', { level: 2, name: 'Remote control' });
    await expect(main.getByText(/^Stopped at the box at .+ You can try again at /)).toBeVisible();
    await expect(main.getByRole('button', { name: 'Ping', exact: true })).toBeDisabled();
    const viewport = page.viewportSize() ?? { width, height: 720 };
    await page.setViewportSize({ width, height: 2_400 });
    await shot(remote.locator('xpath=ancestor::*[contains(@class, "astryx-section")][1]'), 'remote-stopped-at-box', 'light');
    await page.setViewportSize(viewport);
    await page.unrouteAll({ behavior: 'wait' }); // a devices refetch in flight at teardown would be disposed mid-read
  });

  // D-25.2-e: the box's voice phrases, connected and in guest mode (the catalog lives on the live box, so it is mocked).
  test('Voice phrases, connected and guest, light and dark', async ({ page, api, cleanup }, info) => {
    test.setTimeout(120_000);
    const width = info.project.name === 'mobile-390' ? 390 : 1280;
    const paired = await pairFakeCardputer(E2E_API_PORT, async (userCode) => {
      const lookup = await api.post('/api/pair/lookup', { data: { user_code: userCode } });
      await ok('pair lookup', lookup);
      const { pairing_id } = (await lookup.json()) as { pairing_id: string };
      await ok('pair approve', await api.post('/api/pair/approve', { data: { pairing_id, name: NAME } }));
    }, 'PortalGo');
    cleanup(async () => ok('revoke device', await api.delete(`/api/devices/${paired.deviceId}`)));
    const out = join(REPO_ROOT, 'docs', 'plans', 'evidence', '25.2');
    const targets = [
      { id: 'home', label: 'Home', phrases: ['go home'] },
      { id: 'app:photos', label: 'Photos', phrases: ['photos', 'show my photos'] },
      { id: 'settings.volume', label: 'Volume', phrases: ['volume'] },
    ];
    const OWN_PHRASES = { home: ['take me home'], 'app:photos': ['pictures', 'my album', 'gallery', 'snapshots', 'memories'] };
    const main = page.getByRole('main');
    for (const scheme of ['light', 'dark'] as const) {
      for (const guest of [false, true]) {
        await page.emulateMedia({ colorScheme: scheme });
        // The owner's own phrases show as Tokens; Photos is at the cap of five, so its field says so.
        await fakeBobOs(page, paired.deviceId, false, null, { voice_commands: { aliases: guest ? {} : OWN_PHRASES, disabled: [] } });
        await page.route(`**/api/devices/${paired.deviceId}/voice-catalog`, (route) => route.fulfill({
          json: { id: paired.deviceId, connected: true, guest, targets: guest ? targets.slice(1) : targets },
        }));
        await page.goto(`/devices/${paired.deviceId}`);
        const heading = main.getByRole('heading', { level: 2, name: 'Voice phrases' });
        await expect(heading).toBeVisible();
        await expect(main.getByText('"show my photos"')).toBeVisible();
        await expectVoicePhrasesState(main, guest);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await shotTallSection(page, heading, width, join(out, `${width}-${scheme}-voice-phrases${guest ? '-guest' : ''}.png`));
      }
    }
    await page.unrouteAll({ behavior: 'wait' }); // a devices refetch in flight at teardown would be disposed mid-read
  });

  // D-40.4-d: the slideshow folder Selector (the folders list is mocked; the PUT is not needed for a shot).
  test('Slideshow folder, light and dark', async ({ page, api, cleanup }, info) => {
    test.setTimeout(120_000);
    const width = info.project.name === 'mobile-390' ? 390 : 1280;
    const paired = await pairFakeCardputer(E2E_API_PORT, async (userCode) => {
      const lookup = await api.post('/api/pair/lookup', { data: { user_code: userCode } });
      await ok('pair lookup', lookup);
      const { pairing_id } = (await lookup.json()) as { pairing_id: string };
      await ok('pair approve', await api.post('/api/pair/approve', { data: { pairing_id, name: NAME } }));
    }, 'PortalGo');
    cleanup(async () => ok('revoke device', await api.delete(`/api/devices/${paired.deviceId}`)));
    const out = join(REPO_ROOT, 'docs', 'plans', 'evidence', '40.4');
    const folders = [
      { id: '1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b', name: 'Family', photos: 12, slideshow: true },
      { id: '2c3d4e5f-6071-4829-9bac-1d2e3f4a5b6c', name: 'Garden', photos: 1, slideshow: false },
    ];
    const main = page.getByRole('main');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await fakeBobOs(page, paired.deviceId, false);
      await page.route('**/api/devices/photo-folders', (route) => route.fulfill({ json: { folders } }));
      await page.goto(`/devices/${paired.deviceId}`);
      const trigger = main.getByRole('button', { name: /^Slideshow/ });
      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      const folder = main.getByRole('combobox', { name: 'Folder' });
      await expect(folder).toContainText('Family');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const group = trigger.locator('xpath=ancestor::*[.//button[starts-with(normalize-space(.), "Sound")]][1]');
      await page.setViewportSize({ width, height: 2_400 });
      await group.scrollIntoViewIfNeeded();
      await group.screenshot({ path: join(out, `${width}-${scheme}-slideshow-folder.png`), animations: 'disabled' });
      await folder.click();
      const options = page.getByRole('listbox');
      await expect(options.getByRole('option', { name: /Garden/ })).toBeVisible();
      await options.screenshot({ path: join(out, `${width}-${scheme}-slideshow-folder-options.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await page.setViewportSize({ width, height: 720 });
    }
    await page.unrouteAll({ behavior: 'wait' }); // a devices refetch in flight at teardown would be disposed mid-read
  });

  // D-40.4-d2: the folder list, its delete confirm and the empty state, under the Folder Selector (routes mocked).
  test('Photo folder list, delete confirm and empty state, light and dark', async ({ page, api, cleanup }, info) => {
    test.setTimeout(120_000);
    const width = info.project.name === 'mobile-390' ? 390 : 1280;
    const paired = await pairFakeCardputer(E2E_API_PORT, async (userCode) => {
      const lookup = await api.post('/api/pair/lookup', { data: { user_code: userCode } });
      await ok('pair lookup', lookup);
      const { pairing_id } = (await lookup.json()) as { pairing_id: string };
      await ok('pair approve', await api.post('/api/pair/approve', { data: { pairing_id, name: NAME } }));
    }, 'PortalGo');
    cleanup(async () => ok('revoke device', await api.delete(`/api/devices/${paired.deviceId}`)));
    const out = join(REPO_ROOT, 'docs', 'plans', 'evidence', '40.4');
    const main = page.getByRole('main');
    for (const scheme of ['light', 'dark'] as const) {
      const folders = [
        { id: '3d4e5f60-7182-4930-8cbd-2e3f4a5b6c7d', name: 'Baby', photos: 3, slideshow: true },
        { id: '2c3d4e5f-6071-4829-9bac-1d2e3f4a5b6c', name: 'Garden', photos: 1, slideshow: false },
      ];
      await page.emulateMedia({ colorScheme: scheme });
      await fakeBobOs(page, paired.deviceId, false);
      await page.route('**/api/devices/photo-folders', (route) => route.fulfill({ json: { folders } }));
      await page.route('**/api/devices/photo-folders/*', (route) => {
        // DELETE only: a PUT /slideshow must never remove a folder.
        if (route.request().method() !== 'DELETE') return route.fallback();
        const id = route.request().url().split('/').pop();
        const index = folders.findIndex((folder) => folder.id === id);
        if (index < 0) return route.fulfill({ status: 404 });
        folders.splice(index, 1);
        return route.fulfill({ status: 204 });
      });
      await page.goto(`/devices/${paired.deviceId}`);
      const trigger = main.getByRole('button', { name: /^Slideshow/ });
      await trigger.click();
      const list = main.getByRole('list', { name: 'Photo folders' });
      await expect(list).toContainText('Baby');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const group = trigger.locator('xpath=ancestor::*[.//button[starts-with(normalize-space(.), "Sound")]][1]');
      await page.setViewportSize({ width, height: 2_400 });
      await group.scrollIntoViewIfNeeded();
      await group.screenshot({ path: join(out, `${width}-${scheme}-folder-list.png`), animations: 'disabled' });
      await main.getByRole('button', { name: 'Delete Baby' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Delete Baby?' });
      await expect(dialog).toBeVisible();
      await page.screenshot({ path: join(out, `${width}-${scheme}-folder-delete-confirm.png`), animations: 'disabled' });
      await dialog.getByRole('button', { name: 'Delete' }).click();
      await expect(list).not.toContainText('Baby');
      await expect(main.getByRole('combobox', { name: 'Folder' })).toContainText('All photos');
      await main.getByRole('button', { name: 'Delete Garden' }).click();
      await page.getByRole('alertdialog', { name: 'Delete Garden?' }).getByRole('button', { name: 'Delete' }).click();
      await expect(main.getByText('No folders yet')).toBeVisible();
      await group.screenshot({ path: join(out, `${width}-${scheme}-folder-empty.png`), animations: 'disabled' });
      await page.setViewportSize({ width, height: 720 });
    }
    await page.unrouteAll({ behavior: 'wait' }); // a devices refetch in flight at teardown would be disposed mid-read
  });
});
