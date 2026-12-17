import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Device } from './devices-api';
import { DeviceSettingsGroups } from './device-settings-groups';

const fetchWithAuth = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('@/lib/auth/use-session', () => ({ fetchWithAuth }));
// The folder Selector loads its own list; slideshow-folder.test.tsx covers it, so these settings tests stay on PATCH.
vi.mock('./slideshow-folder', () => ({ SlideshowFolder: () => null }));

const SETTINGS: Device['settings'] = {
  volume: 6, muted: false, mode: 'ptt', dnd: false, ring_seconds: 30, ring_sound: 'classic', wake_word: 'bob',
};
const OFFLINE: Device['live'] = { connected: false, battery_pct: null, charging: null, fw_version: null };
const ONLINE: Device['live'] = { connected: true, battery_pct: 81, charging: true, fw_version: '1.4.0' };
const DEVICE: Device = {
  id: '6f9f2b2e-7c1a-4d3e-9a5b-0c1d2e3f4a5b',
  name: 'Kitchen',
  model: 'M5Stack Cardputer',
  paired_at: 1756100000000,
  last_seen_at: 1756100500000,
  settings: SETTINGS,
  pending: false,
  settings_supported: true,
  ring_settings_supported: true,
  wake_word_supported: false,
  live: OFFLINE,
};
const settingsUrl = `/api/devices/${DEVICE.id}/settings`;

const isDisabled = (element: HTMLElement): boolean =>
  element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true';

function saved(settings: Partial<Device['settings']>): Response {
  return new Response(JSON.stringify({ id: DEVICE.id, settings: { ...SETTINGS, ...settings }, delivered: true, pending: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function patchBodies(): unknown[] {
  return fetchWithAuth.mock.calls.filter(([url]) => url === settingsUrl).map(([, init]) => JSON.parse(String(init?.body)) as unknown);
}

// As the page does: a saved change replaces the device's settings and pending.
function Harness({ initial }: { initial: Device }) {
  const [device, setDevice] = useState(initial);
  return <DeviceSettingsGroups device={device} onSaved={(settings, pending, os_settings) => setDevice((d) => ({ ...d, settings, pending, ...(os_settings ? { os_settings } : {}) }))} />;
}

function renderGroups(overrides: Partial<Device> = {}) {
  render(<Harness initial={{ ...DEVICE, ...overrides }} />);
  return userEvent.setup();
}

/** A group's row is a button named by its name and summary. */
function groupRow(name: string): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`^${name}`) });
}

async function open(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  await user.click(groupRow(name));
}

beforeEach(() => {
  vi.useRealTimers();
  fetchWithAuth.mockReset();
});

describe('DeviceSettingsGroups: the folded groups (#668, #1240)', () => {
  it('lists Sound and Listening folded, each with a one-line summary; Mute, DND, Screen and About live elsewhere', () => {
    renderGroups({ settings: { ...SETTINGS, volume: 4, mode: 'wake', ring_sound: 'chime', ring_seconds: 60, wake_word: 'bob' }, wake_word_supported: true, live: ONLINE });
    expect(groupRow('Sound').textContent).toContain('Volume 4 · Chime ring, 1 minute');
    expect(groupRow('Listening').textContent).toContain('Hands-free · "Hey Bob"');
    for (const name of ['Sound', 'Listening']) expect(groupRow(name).getAttribute('aria-expanded')).toBe('false');
    for (const gone of ['Quiet', 'Screen', 'Voice and language', 'About']) expect(screen.queryByRole('button', { name: new RegExp(`^${gone}`) })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('says Muted in the Sound summary when muted', () => {
    renderGroups({ settings: { ...SETTINGS, muted: true } });
    expect(groupRow('Sound').textContent).toContain('Muted · Classic ring, 30 seconds');
  });

  it('offers no wake word choice: Hey Bob is the only one', async () => {
    const user = renderGroups({ wake_word_supported: true, settings: { ...SETTINGS, mode: 'wake' } });
    await open(user, 'Listening');
    expect(screen.queryByRole('combobox', { name: 'Wake word' })).toBeNull();
  });

  it('opens one group at a time', async () => {
    const user = renderGroups();
    await open(user, 'Sound');
    expect(groupRow('Sound').getAttribute('aria-expanded')).toBe('true');
    await open(user, 'Listening');
    expect(groupRow('Listening').getAttribute('aria-expanded')).toBe('true');
    expect(groupRow('Sound').getAttribute('aria-expanded')).toBe('false');
  });
});

describe('DeviceSettingsGroups controls (#327)', () => {
  it('shows the stored values with accessible names', async () => {
    const user = renderGroups({ settings: { ...SETTINGS, volume: 4, mode: 'wake' }, live: ONLINE });
    await open(user, 'Sound');
    expect(screen.getByRole('slider', { name: 'Volume' }).getAttribute('aria-valuenow')).toBe('4');
    await open(user, 'Listening');
    expect(screen.getByRole('combobox', { name: 'Listening mode' }).textContent).toContain('Hands-free');
    expect(screen.queryByText(/back online/)).toBeNull();
  });

  it('says an offline device applies changes when it is back online', () => {
    renderGroups();
    expect(screen.getByText('Changes apply when Kitchen is back online.')).toBeTruthy();
  });

  it('the listening mode saves the chosen mode and shows the server value', async () => {
    fetchWithAuth.mockResolvedValueOnce(saved({ mode: 'announce_only' }));
    const user = renderGroups();
    await open(user, 'Listening');
    await user.click(screen.getByRole('combobox', { name: 'Listening mode' }));
    await user.click(await screen.findByRole('option', { name: 'Announcements only' }));
    expect(patchBodies()).toEqual([{ mode: 'announce_only' }]);
    await waitFor(() => expect(groupRow('Listening').textContent).toContain('Announcements only'));
  });

  it('the volume saves from the keyboard, and a failed save reverts with a Banner', async () => {
    fetchWithAuth.mockResolvedValueOnce(saved({ volume: 7 }));
    fetchWithAuth.mockRejectedValueOnce(new TypeError('offline'));
    const user = renderGroups();
    await open(user, 'Sound');
    act(() => screen.getByRole('slider', { name: 'Volume' }).focus());
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(groupRow('Sound').textContent).toContain('Volume 7'));
    act(() => screen.getByRole('slider', { name: 'Volume' }).focus());
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(screen.getByText("Couldn't change the volume.")).toBeTruthy());
    await waitFor(() => expect(screen.getByRole('slider', { name: 'Volume' }).getAttribute('aria-valuenow')).toBe('7'));
    expect(patchBodies()).toEqual([{ volume: 7 }, { volume: 6 }]);
  });

  // c1: the lead's report: Home then ArrowRight x8 left the volume at 0.
  it('keyboard Home, ArrowRight x8 and End each move the volume, and save once with the final value', async () => {
    // The server answers each PATCH with what it was sent.
    fetchWithAuth.mockImplementation(async (_url, init) =>
      saved(typeof init?.body === 'string' ? (JSON.parse(init.body) as Partial<Device['settings']>) : {}));
    // c3: fake timers make the 400 ms settle deterministic, so "one save per
    // burst" is exact here; the e2e only checks the last save, under real timing.
    await open(renderGroups(), 'Sound');
    const volume = (): HTMLElement => screen.getByRole('slider', { name: 'Volume' });
    // Only the settle's timers are faked. The keys go through fireEvent: after
    // each userEvent action the library waits on a setTimeout(0) that faked
    // timers never fire.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const press = (key: string, times = 1): void => {
        for (let i = 0; i < times; i += 1) fireEvent.keyDown(volume(), { key });
      };
      const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      act(() => volume().focus());
      press('Home');
      expect(volume().getAttribute('aria-valuenow')).toBe('0');
      await settle(300); // a gap shorter than the settle is still one burst
      press('ArrowRight', 8);
      expect(volume().getAttribute('aria-valuenow')).toBe('8');
      await settle(399);
      expect(patchBodies()).toEqual([]);
      await settle(1);
      expect(patchBodies()).toEqual([{ volume: 8 }]);
      expect(groupRow('Sound').textContent).toContain('Volume 8');
      expect(volume().getAttribute('aria-valuenow')).toBe('8');
      act(() => volume().focus());
      press('End');
      expect(volume().getAttribute('aria-valuenow')).toBe('10');
      await settle(400);
      expect(patchBodies()).toEqual([{ volume: 8 }, { volume: 10 }]);
      expect(groupRow('Sound').textContent).toContain('Volume 10');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says Applying… (announced) only while a change waits', async () => {
    fetchWithAuth.mockResolvedValueOnce(saved({ ring_sound: 'chime' }));
    const user = renderGroups();
    expect(screen.queryByText('Applying…')).toBeNull();
    await open(user, 'Sound');
    await user.click(screen.getByRole('combobox', { name: 'Ring sound' }));
    await user.click(await screen.findByRole('option', { name: 'Chime' }));
    expect(await screen.findByText('Applying…')).toBeTruthy();
    await waitFor(() => {
      const regions = Array.from(document.querySelectorAll('[aria-live="polite"]'));
      expect(regions.map((region) => region.textContent).join(' ')).toContain('Kitchen settings applying');
    });
  });

  it('firmware that never reported its settings: one note at the top, controls off', async () => {
    const user = renderGroups({ settings_supported: false, ring_settings_supported: false });
    expect(screen.getByText('Update Kitchen to change settings from here.')).toBeTruthy();
    expect(groupRow('Sound').textContent).not.toContain('Needs a firmware update');
    await open(user, 'Sound');
    expect(screen.getByRole('slider', { name: 'Volume' }).getAttribute('aria-disabled')).toBe('true');
    expect(isDisabled(screen.getByRole('combobox', { name: 'Ring sound' }))).toBe(true);
  });
});

describe('DeviceSettingsGroups timer ring settings (#389)', () => {
  it('shows the stored ring length and sound, states the range, and offers the lengths', async () => {
    const user = renderGroups({ settings: { ...SETTINGS, ring_seconds: 45, ring_sound: 'chime' } });
    await open(user, 'Sound');
    expect(screen.getByRole('combobox', { name: 'Timer ring length' }).textContent).toContain('45 seconds');
    expect(screen.getByRole('combobox', { name: 'Ring sound' }).textContent).toContain('Chime');
    expect(screen.getByText('How long a timer or alarm rings, 10 to 120 seconds.')).toBeTruthy();
    await user.click(screen.getByRole('combobox', { name: 'Timer ring length' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      '10 seconds', '20 seconds', '30 seconds', '45 seconds', '1 minute', '90 seconds', '2 minutes',
    ]);
  });

  it('saves a ring length, and a stored length off the choices still shows', async () => {
    fetchWithAuth.mockResolvedValueOnce(saved({ ring_seconds: 60 }));
    const user = renderGroups({ settings: { ...SETTINGS, ring_seconds: 25 } });
    await open(user, 'Sound');
    expect(screen.getByRole('combobox', { name: 'Timer ring length' }).textContent).toContain('25 seconds');
    await user.click(screen.getByRole('combobox', { name: 'Timer ring length' }));
    await user.click(await screen.findByRole('option', { name: '1 minute' }));
    expect(patchBodies()).toEqual([{ ring_seconds: 60 }]);
    await waitFor(() => expect(groupRow('Sound').textContent).toContain('Classic ring, 1 minute'));
  });

  it('disables only the ring controls, saying "Needs a firmware update", for firmware without ring support', async () => {
    const user = renderGroups({ ring_settings_supported: false });
    await open(user, 'Sound');
    expect(isDisabled(screen.getByRole('combobox', { name: 'Timer ring length' }))).toBe(true);
    expect(isDisabled(screen.getByRole('combobox', { name: 'Ring sound' }))).toBe(true);
    expect(screen.getAllByText('Needs a firmware update').length).toBeGreaterThan(0);
    expect(screen.getByRole('slider', { name: 'Volume' }).getAttribute('aria-disabled')).not.toBe('true');
  });
});

describe('DeviceSettingsGroups notification privacy (Bob OS row 19)', () => {
  it('shows only for a Bob OS device', () => {
    renderGroups();
    expect(screen.queryByRole('button', { name: /^Notifications/ })).toBeNull();
  });

  it('a stored auto reads as a plain sentence, never "Auto"', () => {
    renderGroups({ os_settings: { notification_privacy: 'auto', personality: 'cheerful' } });
    expect(groupRow('Notifications').textContent).toContain('Decided by Bob');
    expect(groupRow('Notifications').textContent).not.toMatch(/\bAuto\b/);
  });

  it.each([
    ["Just say there's a message", 'private', 'full'],
    ['Show the message', 'full', 'private'],
  ] as const)('choosing "%s" saves notification_privacy %s', async (option, value, stored) => {
    fetchWithAuth.mockResolvedValueOnce(new Response(JSON.stringify({
      id: DEVICE.id, settings: SETTINGS, os_settings: { notification_privacy: value, personality: 'cheerful' }, delivered: true, pending: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const user = renderGroups({ os_settings: { notification_privacy: stored, personality: 'cheerful' } });
    await open(user, 'Notifications');
    await user.click(screen.getByRole('combobox', { name: 'Notifications on Bob' }));
    await user.click(await screen.findByRole('option', { name: option }));
    expect(patchBodies()).toEqual([{ notification_privacy: value }]);
    await waitFor(() => expect(groupRow('Notifications').textContent).toContain(option));
  });
});

describe('DeviceSettingsGroups personality (Bob OS row 16)', () => {
  it('shows only for a Bob OS device', () => {
    renderGroups();
    expect(screen.queryByRole('button', { name: /^Personality/ })).toBeNull();
  });

  it.each([
    ['Cheerful', 'cheerful', 'calm'],
    ['Calm', 'calm', 'cheerful'],
    ['Playful', 'playful', 'cheerful'],
    ['Gentle', 'gentle', 'cheerful'],
  ] as const)('choosing "%s" saves personality %s', async (option, value, stored) => {
    fetchWithAuth.mockResolvedValueOnce(new Response(JSON.stringify({
      id: DEVICE.id, settings: SETTINGS, os_settings: { notification_privacy: 'full', personality: value }, delivered: true, pending: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const user = renderGroups({ os_settings: { notification_privacy: 'full', personality: stored } });
    await open(user, 'Personality');
    await user.click(screen.getByRole('combobox', { name: 'How Bob talks' }));
    await user.click(await screen.findByRole('option', { name: option }));
    expect(patchBodies()).toEqual([{ personality: value }]);
    await waitFor(() => expect(groupRow('Personality').textContent).toContain(option));
  });
});

describe('DeviceSettingsGroups listening modes from the web (Bob OS row 6.4, O3/O4, D31)', () => {
  const OS = { notification_privacy: 'full', personality: 'cheerful' } as const;
  function savedOs(settings: Partial<Device['settings']>, os: { mic_off?: boolean; silent?: boolean }): Response {
    return new Response(JSON.stringify({
      id: DEVICE.id, settings: { ...SETTINGS, ...settings }, os_settings: { ...OS, mic_off: false, silent: false, ...os }, delivered: true, pending: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  async function modeOptions(user: ReturnType<typeof userEvent.setup>): Promise<string[]> {
    await open(user, 'Listening');
    await user.click(screen.getByRole('combobox', { name: 'Listening mode' }));
    return (await screen.findAllByRole('option')).map((option) => option.textContent ?? '');
  }

  it('a device without Bob OS keeps its three modes, with wake word named Hands-free', async () => {
    const user = renderGroups();
    expect(await modeOptions(user)).toEqual(['Push to talk', 'Hands-free', 'Announcements only']);
  });

  it("a Bob OS device offers the box's modes: Hands-free, Push to talk, Announce only, Mic off, Silent", async () => {
    const user = renderGroups({ os_settings: { ...OS, mic_off: false, silent: false } });
    expect(await modeOptions(user)).toEqual(['Hands-free', 'Push to talk', 'Announce only', 'Mic off', 'Silent']);
  });

  it('Mic off saves mic_off true and then shows as chosen', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedOs({}, { mic_off: true }));
    const user = renderGroups({ os_settings: { ...OS, mic_off: false, silent: false } });
    await modeOptions(user);
    await user.click(await screen.findByRole('option', { name: 'Mic off' }));
    expect(patchBodies()).toEqual([{ mic_off: true }]);
    await waitFor(() => expect(groupRow('Listening').textContent).toContain('Mic off'));
  });

  it('Silent saves silent true', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedOs({}, { silent: true }));
    const user = renderGroups({ os_settings: { ...OS, mic_off: false, silent: false } });
    await modeOptions(user);
    await user.click(await screen.findByRole('option', { name: 'Silent' }));
    expect(patchBodies()).toEqual([{ silent: true }]);
    await waitFor(() => expect(groupRow('Listening').textContent).toContain('Silent'));
  });

  it('leaving Silent for a listening mode saves the mode and silent false', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedOs({ mode: 'wake' }, {}));
    const user = renderGroups({ os_settings: { ...OS, mic_off: false, silent: true } });
    await modeOptions(user);
    await user.click(await screen.findByRole('option', { name: 'Hands-free' }));
    expect(patchBodies()).toEqual([{ mode: 'wake', silent: false }]);
  });

  it('with the mic off, Mic off shows as chosen and the control is off: the mic comes back on only at Bob', async () => {
    const user = renderGroups({ os_settings: { ...OS, mic_off: true, silent: false } });
    expect(groupRow('Listening').textContent).toContain('Mic off');
    await open(user, 'Listening');
    const mode = screen.getByRole('combobox', { name: 'Listening mode' });
    expect(mode.textContent).toContain('Mic off');
    expect(isDisabled(mode)).toBe(true);
    expect(screen.getAllByText('Turn the mic back on at Bob.').length).toBeGreaterThan(0);
    expect(patchBodies()).toEqual([]);
  });
});

describe('DeviceSettingsGroups slideshow (Bob OS row 2.2)', () => {
  type Kind = 'photos' | 'tasks' | 'routines' | 'timers' | 'calendar';
  const AMBIENT = { enabled: true, start_after_s: 300, slide_s: 10, kinds: ['photos', 'tasks'] as Kind[] };
  const OS = { notification_privacy: 'full', personality: 'cheerful', ambient: AMBIENT, ambient_photos: 'selfies' } as const;
  function savedAmbient(os: Record<string, unknown>): Response {
    return new Response(JSON.stringify({
      id: DEVICE.id, settings: SETTINGS, os_settings: { ...OS, ...os }, delivered: true, pending: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  const whole = (change: Partial<typeof AMBIENT>) => ({ ambient: { ...AMBIENT, ...change } });

  it('shows only for a Bob OS device', () => {
    renderGroups();
    expect(screen.queryByRole('button', { name: /^Slideshow/ })).toBeNull();
  });

  it('sums up as on, starting after 5 minutes', () => {
    renderGroups({ os_settings: OS });
    expect(groupRow('Slideshow').textContent).toContain('On · starts after 5 minutes');
  });

  it('turning it off sends the whole ambient object', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedAmbient(whole({ enabled: false })));
    const user = renderGroups({ os_settings: OS });
    await open(user, 'Slideshow');
    await user.click(screen.getByRole('switch', { name: 'Slideshow' }));
    expect(patchBodies()).toEqual([{ ambient: { enabled: false, start_after_s: 300, slide_s: 10, kinds: ['photos', 'tasks'] } }]);
    await waitFor(() => expect(groupRow('Slideshow').textContent).toContain('Off'));
  });

  it('Starts after saves start_after_s inside the whole ambient object', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedAmbient(whole({ start_after_s: 900 })));
    const user = renderGroups({ os_settings: OS });
    await open(user, 'Slideshow');
    await user.click(screen.getByRole('combobox', { name: 'Starts after' }));
    await user.click(await screen.findByRole('option', { name: '15 minutes' }));
    expect(patchBodies()).toEqual([{ ambient: { enabled: true, start_after_s: 900, slide_s: 10, kinds: ['photos', 'tasks'] } }]);
  });

  it('Each slide saves slide_s inside the whole ambient object', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedAmbient(whole({ slide_s: 60 })));
    const user = renderGroups({ os_settings: OS });
    await open(user, 'Slideshow');
    await user.click(screen.getByRole('combobox', { name: 'Each slide' }));
    await user.click(await screen.findByRole('option', { name: '1 minute' }));
    expect(patchBodies()).toEqual([{ ambient: { enabled: true, start_after_s: 300, slide_s: 60, kinds: ['photos', 'tasks'] } }]);
  });

  it('Shows adds a kind in the server order and keeps the rest of ambient', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedAmbient(whole({ kinds: ['photos', 'tasks', 'timers'] })));
    const user = renderGroups({ os_settings: { ...OS, ambient: { ...AMBIENT, kinds: ['tasks', 'photos'] } } });
    await open(user, 'Slideshow');
    await user.click(screen.getByRole('checkbox', { name: 'Timers' }));
    expect(patchBodies()).toEqual([{ ambient: { enabled: true, start_after_s: 300, slide_s: 10, kinds: ['photos', 'tasks', 'timers'] } }]);
  });

  it('Shows removes a kind', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedAmbient(whole({ kinds: ['photos'] })));
    const user = renderGroups({ os_settings: OS });
    await open(user, 'Slideshow');
    await user.click(screen.getByRole('checkbox', { name: 'Tasks' }));
    expect(patchBodies()).toEqual([{ ambient: { enabled: true, start_after_s: 300, slide_s: 10, kinds: ['photos'] } }]);
  });

  it('Photos saves ambient_photos', async () => {
    fetchWithAuth.mockResolvedValueOnce(savedAmbient({ ambient_photos: 'selfies_and_chat' }));
    const user = renderGroups({ os_settings: OS });
    await open(user, 'Slideshow');
    await user.click(screen.getByRole('combobox', { name: 'Photos' }));
    await user.click(await screen.findByRole('option', { name: 'Selfies and chat photos' }));
    expect(patchBodies()).toEqual([{ ambient_photos: 'selfies_and_chat' }]);
  });
});
