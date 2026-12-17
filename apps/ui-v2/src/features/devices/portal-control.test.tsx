import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getControl, type ControlStatus, type DeviceControl } from './devices-api';
import { PortalControl } from './portal-control';

const fetchWithAuth = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('@/lib/auth/use-session', () => ({ fetchWithAuth }));

// The Portal Go's Build.MODEL (docs/portal/handoff.md: ro.product.model=PortalGo).
const DEVICE = { id: '6f9f2b2e-7c1a-4d3e-9a5b-0c1d2e3f4a5b', name: 'Living room', model: 'PortalGo' };
const CONTROL = `/api/devices/${DEVICE.id}/control`;
const COMMANDS = `${CONTROL}/commands`;
const LOGS = `${CONTROL}/logs`;
const DIAGNOSTICS = `${CONTROL}/diagnostics`;
const MIRROR = `/api/devices/${DEVICE.id}/mirror/frame`;
const STATUS: ControlStatus = {
  app_version: '0.1.0',
  version_code: 1,
  bob_in_front: true,
  screen_on: true,
  volume: 4,
  battery: { percent: 100, charging: true },
  permissions: { mic: 'granted', camera: 'denied' },
  wifi: { rssi_dbm: -55, level: 3 },
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** What GET /control answers; each POST answers with the next reply (default ok); each logs read the next page. */
let control: DeviceControl;
let replies: Array<() => Response | Promise<Response>>;
let logPages: unknown[];
let bundle: () => Response;
/** Each mirror read answers the next reply, then `mirrorNext` (default the server's 204 no frame). */
let mirrorReplies: Array<() => Response>;
let mirrorNext: () => Response;

/** The queued reply for a command POST or a mirror read, else undefined (the route below answers). */
function queuedReply(url: string, method: string): (() => Response | Promise<Response>) | undefined {
  if (method === 'POST' && url === COMMANDS) return replies.shift() ?? (() => json(200, { ok: true, result: {}, ms: 12 }));
  if (url === MIRROR) return mirrorReplies.shift() ?? mirrorNext;
  return undefined;
}

beforeEach(() => {
  bundle = () => json(404, {});
  mirrorReplies = [];
  mirrorNext = () => new Response(null, { status: 204 });
  control = {
    online: true, last_seen: new Date(Date.now() - 2 * 60_000).toISOString(), status: STATUS,
    crashes: [], update: null, diagnostics: null, logs: { streaming: false }, remote: { active: false, stopped_at_box: null },
    mirror: { active: false, fps: null },
  };
  replies = [];
  logPages = [];
  fetchWithAuth.mockReset();
  fetchWithAuth.mockImplementation(async (input, init) => {
    const url = String(input);
    const queued = queuedReply(url, init?.method ?? 'GET');
    if (queued !== undefined) return queued();
    if (url === CONTROL) return json(200, control);
    if (url.startsWith(`${LOGS}?after=`)) return json(200, logPages.shift() ?? { lines: [], streaming: true, next: Number(url.split('=')[1]) });
    if (url === DIAGNOSTICS) return bundle();
    return json(404, {});
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

const gets = (): number => fetchWithAuth.mock.calls.filter(([url, init]) => url === CONTROL && (init?.method ?? 'GET') === 'GET').length;
const posted = (): unknown[] => fetchWithAuth.mock.calls
  .filter(([url, init]) => url === COMMANDS && init?.method === 'POST')
  .map(([, init]) => JSON.parse(String(init?.body)));
const logReads = (): string[] => fetchWithAuth.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith(LOGS));
const mirrorReads = (): string[] => fetchWithAuth.mock.calls.map(([url]) => String(url)).filter((url) => url === MIRROR);
const off = (el: HTMLElement): boolean => el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
const COMMAND_BUTTONS = [
  'Bring Bob to front', 'Restart Bob', 'Take a selfie', 'Screen on', 'Screen off', 'Ping', 'Set volume',
  'Check now', 'Start logs', 'Collect diagnostics',
];
/** The log view's lines, as the CodeBlock renders them (one element per line). */
const logLines = (): string[] => Array.from(screen.queryByTestId('bob-log')?.querySelectorAll('[data-line]') ?? [], (el) => el.textContent ?? '');
const line = (seq: number, text = `11-26 22:31:${String(seq).padStart(2, '0')}.316 I BobBox: line ${seq}`): { seq: number; text: string } => ({ seq, text });

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('PortalControl', () => {
  it('shows the status the control service last reported', async () => {
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('In front')).toBeTruthy();
    expect(screen.getByText('Online')).toBeTruthy();
    expect(screen.getByText(/2 minutes ago/)).toBeTruthy();
    expect(screen.getByText('0.1.0 (1)')).toBeTruthy();
    expect(screen.getByText('100%, charging')).toBeTruthy();
    expect(screen.getByText('Allowed')).toBeTruthy(); // microphone
    expect(screen.getByText('Not allowed')).toBeTruthy(); // camera
    expect(screen.getByText('Good · -55 dBm')).toBeTruthy();
    expect(screen.getByText('On')).toBeTruthy();
    expect(screen.queryByText('4 of 10')).toBeNull();
    expect(screen.getByRole('heading', { name: "Move Bob's screen" })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Volume' }).getAttribute('aria-valuenow')).toBe('4');
  });

  it('says when Bob is behind, the screen is off, the battery is unknown and the box is not on Wi-Fi', async () => {
    control.status = { ...STATUS, bob_in_front: false, screen_on: false, battery: { percent: null, charging: null }, wifi: { rssi_dbm: null, level: null } };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('In the background')).toBeTruthy();
    expect(screen.getByText('Off')).toBeTruthy();
    expect(screen.getByText('Unknown')).toBeTruthy();
    expect(screen.getByText('Not on Wi-Fi')).toBeTruthy();
  });

  it('without a status a Portal says the control service has not connected yet, and offers no commands', async () => {
    control = { ...control, online: false, last_seen: null, status: null };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText(/control service hasn't connected yet/)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Remote control' })).toBeTruthy();
    for (const name of COMMAND_BUTTONS) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it.each(['M5Stack Cardputer', 'Bob (Waveshare 1.85C)'])('never on a %s: no section and no request', async (model) => {
    render(<PortalControl device={{ ...DEVICE, model }} />);
    await act(async () => {});
    expect(screen.queryByRole('heading', { name: 'Remote control' })).toBeNull();
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  it('another Android model shows the section only once its control service has reported', async () => {
    control = { ...control, online: false, last_seen: null, status: null };
    const { unmount } = render(<PortalControl device={{ ...DEVICE, model: 'SM-T510' }} />);
    await waitFor(() => expect(gets()).toBe(1));
    await act(async () => {});
    expect(screen.queryByRole('heading', { name: 'Remote control' })).toBeNull();
    unmount();
    control = { ...control, online: true, status: STATUS };
    render(<PortalControl device={{ ...DEVICE, model: 'SM-T510' }} />);
    expect(await screen.findByRole('heading', { level: 2, name: 'Remote control' })).toBeTruthy();
    expect(screen.getByText('In front')).toBeTruthy();
  });

  it('offline: keeps the last status and turns every command off with the reason', async () => {
    control = { ...control, online: false };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('Offline')).toBeTruthy();
    expect(screen.getByText('In front')).toBeTruthy();
    for (const name of COMMAND_BUTTONS) expect(off(screen.getByRole('button', { name })), name).toBe(true);
    expect(off(screen.getByRole('slider', { name: 'Volume' }))).toBe(true);
  });

  it('each button posts its command name and args', async () => {
    const user = userEvent.setup();
    render(<PortalControl device={DEVICE} />);
    await screen.findByText('In front');
    const expected = [
      ['Bring Bob to front', { name: 'bring_to_front', args: {} }],
      ['Restart Bob', { name: 'restart_bob', args: {} }],
      ['Take a selfie', { name: 'take_selfie', args: {} }],
      ['Screen on', { name: 'screen', args: { on: true } }],
      ['Screen off', { name: 'screen', args: { on: false } }],
      ['Ping', { name: 'ping', args: {} }],
      ['Set volume', { name: 'set_volume', args: { volume: 4 } }],
      ['Check now', { name: 'check_update', args: {} }],
      ['Collect diagnostics', { name: 'collect_diagnostics', args: {} }],
      ['Start logs', { name: 'logs_start', args: { max_seconds: 300, max_bytes: 262_144 } }],
      ['Stop logs', { name: 'logs_stop', args: {} }],
    ] as const;
    for (const [index, [label]] of expected.entries()) {
      await user.click(screen.getByRole('button', { name: label }));
      await waitFor(() => expect(posted()).toHaveLength(index + 1));
      await waitFor(() => expect(off(screen.getByRole('button', { name: label }))).toBe(false));
    }
    expect(posted()).toEqual(expected.map(([, body]) => body));
  });

  it.each([
    ['Home', 'home'],
    ['Back', 'back'],
    ['Quick settings', 'qs'],
  ] as const)('%s posts go with its target', async (label, target) => {
    const user = userEvent.setup();
    render(<PortalControl device={DEVICE} />);
    await screen.findByText('In front');
    await user.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(posted()).toEqual([{ name: 'go', args: { target } }]));
    await waitFor(() => expect(off(screen.getByRole('button', { name: label }))).toBe(false));
  });

  it('Set volume sends the volume the slider was moved to, and says what it was set to', async () => {
    const user = userEvent.setup();
    replies.push(() => json(200, { ok: true, result: { volume: 6 }, ms: 40 }));
    render(<PortalControl device={DEVICE} />);
    const slider = await screen.findByRole('slider', { name: 'Volume' });
    act(() => slider.focus());
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(slider.getAttribute('aria-valuenow')).toBe('6');
    await user.click(screen.getByRole('button', { name: 'Set volume' }));
    expect(await screen.findByText('Volume set to 6.')).toBeTruthy();
    expect(posted()).toEqual([{ name: 'set_volume', args: { volume: 6 } }]);
  });

  it('Ping shows the round trip', async () => {
    const user = userEvent.setup();
    replies.push(() => json(200, { ok: true, result: { uptime_s: 42 }, ms: 123 }));
    render(<PortalControl device={DEVICE} />);
    await user.click(await screen.findByRole('button', { name: 'Ping' }));
    expect(await screen.findByText('Living room answered in 123 ms.')).toBeTruthy();
  });

  it.each([
    ['offline', 'Living room is offline.'],
    ['timeout', "Living room didn't answer. Try again."],
    ['no_private_chat', 'Switch Living room to your private chat to take a selfie.'],
    ['busy', 'Living room is busy. Try again in a moment.'],
    ['unsupported', "Living room can't do that yet."],
    ['failed', "Couldn't do that on Living room. Try again."],
  ])('says what went wrong for %s', async (code, message) => {
    const user = userEvent.setup();
    replies.push(() => json(200, { ok: false, error: { code, message: 'from the box' } }));
    render(<PortalControl device={DEVICE} />);
    await user.click(await screen.findByRole('button', { name: 'Take a selfie' }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText('from the box')).toBeNull();
  });

  it('stopped_at_box has its own toast and re-reads the status', async () => {
    const user = userEvent.setup();
    replies.push(() => json(200, { ok: false, error: { code: 'stopped_at_box', message: 'Stopped at the box.' } }));
    render(<PortalControl device={DEVICE} />);
    await user.click(await screen.findByRole('button', { name: 'Restart Bob' }));
    expect(await screen.findByText('Stopped at the box. You can try again in 2 minutes.')).toBeTruthy();
    await waitFor(() => expect(gets()).toBe(2));
  });

  it('stopped at the box: says when, and turns every command off until the 2 minutes pass', async () => {
    const stopped = new Date(2026, 11, 1, 10, 42, 0);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 1, 10, 42, 30));
    control = { ...control, remote: { active: false, stopped_at_box: stopped.toISOString() } };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText(/^Stopped at the box at 10:42\b.*You can try again at 10:44\b/)).toBeTruthy();
    for (const name of COMMAND_BUTTONS) expect(off(screen.getByRole('button', { name }))).toBe(true);
    expect(screen.queryByText("You're controlling Bob.")).toBeNull();
  });

  it('stopped at the box: the commands come back on when the time passes', async () => {
    control = { ...control, remote: { active: false, stopped_at_box: new Date(Date.now() - 119_400).toISOString() } };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText(/^Stopped at the box at/)).toBeTruthy();
    expect(off(screen.getByRole('button', { name: 'Ping' }))).toBe(true);
    await waitFor(() => expect(off(screen.getByRole('button', { name: 'Ping' }))).toBe(false), { timeout: 3_000 });
    expect(screen.queryByText(/^Stopped at the box at/)).toBeNull();
  });

  it('an old Stop at the box no longer holds the commands', async () => {
    control = { ...control, remote: { active: false, stopped_at_box: new Date(Date.now() - 10 * 60_000).toISOString() } };
    render(<PortalControl device={DEVICE} />);
    expect(off(await screen.findByRole('button', { name: 'Ping' }))).toBe(false);
    expect(screen.queryByText(/^Stopped at the box at/)).toBeNull();
  });

  it('says the owner is controlling Bob while a remote session is open', async () => {
    control = { ...control, remote: { active: true, stopped_at_box: null } };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText("You're controlling Bob.")).toBeTruthy();
  });

  it('a 400 unknown command asks for an update, and a network failure is a plain failure', async () => {
    const user = userEvent.setup();
    replies.push(() => json(400, { error: { code: 'unknown_command' } }));
    replies.push(() => Promise.reject(new TypeError('offline')));
    render(<PortalControl device={DEVICE} />);
    await user.click(await screen.findByRole('button', { name: 'Restart Bob' }));
    expect(await screen.findByText('Update Bob on Living room to use this.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ping' }));
    expect(await screen.findByText("Couldn't do that on Living room. Try again.")).toBeTruthy();
  });

  it('turns every command off while one is in flight', async () => {
    const user = userEvent.setup();
    let answer: (response: Response) => void = () => {};
    replies.push(() => new Promise<Response>((resolve) => { answer = resolve; }));
    render(<PortalControl device={DEVICE} />);
    await user.click(await screen.findByRole('button', { name: 'Restart Bob' }));
    await waitFor(() => expect(off(screen.getByRole('button', { name: 'Ping' }))).toBe(true));
    for (const name of COMMAND_BUTTONS.filter((label) => label !== 'Restart Bob')) expect(off(screen.getByRole('button', { name })), name).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Ping' }));
    expect(posted()).toHaveLength(1);
    await act(async () => answer(json(200, { ok: true, result: {}, ms: 30 })));
    expect(await screen.findByText('Bob is restarting.')).toBeTruthy();
    await waitFor(() => expect(off(screen.getByRole('button', { name: 'Ping' }))).toBe(false));
  });

  it('reads the status every 5 s while the page is visible, and stops when hidden or unmounted', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { unmount } = render(<PortalControl device={DEVICE} />);
    await screen.findByText('In front');
    expect(gets()).toBe(1);
    await act(async () => { vi.advanceTimersByTime(5_000); });
    await waitFor(() => expect(gets()).toBe(2));
    act(() => setVisibility('hidden'));
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(gets()).toBe(2);
    act(() => setVisibility('visible'));
    await waitFor(() => expect(gets()).toBe(3));
    await act(async () => { vi.advanceTimersByTime(5_000); });
    await waitFor(() => expect(gets()).toBe(4));
    unmount();
    await act(async () => { vi.advanceTimersByTime(20_000); });
    expect(gets()).toBe(4);
  });
});

describe('PortalControl updates', () => {
  const UPDATE: DeviceControl['update'] = {
    state: 'ready', current_version_code: 1, target_version_code: 4, target_version_name: '0.2.0', progress: 100, error: null,
    health: null,
  };

  it('shows the installed version, the state and the version waiting for a tap', async () => {
    control.update = UPDATE;
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('Ready: waiting for a tap on the Portal')).toBeTruthy();
    expect(screen.getByText('0.1.0 (1)')).toBeTruthy();
    expect(screen.getByText('0.2.0 (4)')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('shows the download progress while downloading', async () => {
    control.update = { ...UPDATE, state: 'downloading', progress: 40 };
    render(<PortalControl device={DEVICE} />);
    const bar = await screen.findByRole('progressbar', { name: 'Downloading update' });
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
    expect(screen.getByText('Downloading')).toBeTruthy();
  });

  it.each([
    ['idle', 'Up to date'],
    ['checking', 'Checking for updates'],
    ['installing', 'Installing'],
    ['installed', 'Update installed'],
    ['unavailable', 'Update check unavailable'],
  ] as const)('says %s as "%s"', async (state, text) => {
    control.update = { ...UPDATE, state, target_version_code: null, target_version_name: null, progress: null };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('an unavailable check is never "Up to date", and Check now still asks the box', async () => {
    const user = userEvent.setup();
    control.update = { ...UPDATE, state: 'unavailable', target_version_code: null, target_version_name: null, progress: null };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('Update check unavailable')).toBeTruthy();
    expect(screen.queryByText('Up to date')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('Living room is checking for updates.')).toBeTruthy();
    expect(posted()).toEqual([{ name: 'check_update', args: {} }]);
  });

  it('a failed update says why, and a box that never reported says so', async () => {
    control.update = { ...UPDATE, state: 'failed', error: { code: 'hash_mismatch', message: "The download didn't match its checksum." } };
    const { unmount } = render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText("Failed: The download didn't match its checksum.")).toBeTruthy();
    unmount();
    control.update = null;
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('Not reported yet')).toBeTruthy();
  });

  // Row 27.1: the post-install health (welcome within 2 min, no crash for 10 min), and a failed one says the last
  // good build is re-released with a higher version rather than downgraded.
  it('says an install is healthy, or failed and rolling forward with its bounded reason', async () => {
    const installed = { ...UPDATE, state: 'installed' as const, target_version_code: null, target_version_name: null, progress: null };
    control.update = { ...installed, health: { state: 'checking', reason: null } };
    const { unmount } = render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('Checking the update')).toBeTruthy();
    unmount();
    control.update = { ...installed, health: { state: 'ok', reason: null } };
    const healthy = render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('Update healthy')).toBeTruthy();
    healthy.unmount();
    control.update = { ...installed, health: { state: 'failed', reason: 'crash' } };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('Update failed, rolling forward')).toBeTruthy();
    expect(screen.getByText('Bob crashed after the update.')).toBeTruthy();
  });

  it('Check now asks the box to check', async () => {
    const user = userEvent.setup();
    render(<PortalControl device={DEVICE} />);
    await user.click(await screen.findByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('Living room is checking for updates.')).toBeTruthy();
    expect(posted()).toEqual([{ name: 'check_update', args: {} }]);
  });
});

describe('PortalControl logs', () => {
  it('Start streams the logs: reads every 2 s while visible, appends, and says why it stopped', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const user = userEvent.setup();
    replies.push(() => json(200, { ok: true, result: { streaming: true }, ms: 30 }));
    logPages.push({ lines: [line(1)], streaming: true, next: 1 });
    logPages.push({ lines: [line(2), line(3)], streaming: true, next: 3 });
    logPages.push({ lines: [line(4)], streaming: false, next: 4, reason: 'time' });
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText("Start a stream to see Bob's own log lines here.")).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Start logs' }));
    await waitFor(() => expect(logReads()).toEqual([`${LOGS}?after=0`]));
    expect(posted()).toEqual([{ name: 'logs_start', args: { max_seconds: 300, max_bytes: 262_144 } }]);
    await waitFor(() => expect(logLines()).toEqual([line(1).text]));
    await act(async () => { vi.advanceTimersByTime(2_000); });
    await waitFor(() => expect(logLines()).toHaveLength(3));
    expect(logReads()).toEqual([`${LOGS}?after=0`, `${LOGS}?after=1`]);
    act(() => setVisibility('hidden'));
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(logReads()).toHaveLength(2);
    act(() => setVisibility('visible'));
    await act(async () => { vi.advanceTimersByTime(2_000); });
    expect(await screen.findByText('Stopped: time limit reached.')).toBeTruthy();
    expect(logReads()).toEqual([`${LOGS}?after=0`, `${LOGS}?after=1`, `${LOGS}?after=3`]);
    expect(logLines()).toEqual([1, 2, 3, 4].map((seq) => line(seq).text));
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(logReads()).toHaveLength(3);
  });

  it('picks up a stream that is already running, and Stop ends it at once', async () => {
    const user = userEvent.setup();
    control.logs = { streaming: true };
    logPages.push({ lines: [line(7)], streaming: true, next: 7 });
    render(<PortalControl device={DEVICE} />);
    await waitFor(() => expect(logLines()).toEqual([line(7).text]));
    expect(screen.getByText('Streaming. New lines show up every 2 seconds.')).toBeTruthy();
    logPages.push({ lines: [], streaming: false, next: 7 });
    await user.click(screen.getByRole('button', { name: 'Stop logs' }));
    expect(posted()).toEqual([{ name: 'logs_stop', args: {} }]);
    // The box sends its last batch before it acks, so the stop reads it straight away.
    expect(await screen.findByText('Stopped: you stopped it.')).toBeTruthy();
    expect(logReads()).toEqual([`${LOGS}?after=0`, `${LOGS}?after=7`]);
    expect(logLines()).toEqual([line(7).text]);
    expect(off(screen.getByRole('button', { name: 'Stop logs' }))).toBe(true);
  });

  it.each([
    ['bytes', 'Stopped: size limit reached.'],
    ['error', "Stopped: Bob couldn't read its logs."],
    [undefined, 'Stopped.'],
  ])('says a %s end as "%s"', async (reason, text) => {
    control.logs = { streaming: true };
    logPages.push({ lines: [line(1)], streaming: false, next: 1, ...(reason === undefined ? {} : { reason }) });
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('keeps only the last 2000 lines', async () => {
    control.logs = { streaming: true };
    logPages.push({ lines: Array.from({ length: 2_500 }, (_, index) => line(index + 1, `line ${index + 1}`)), streaming: false, next: 2_500 });
    render(<PortalControl device={DEVICE} />);
    await screen.findByText('Stopped.');
    const lines = logLines();
    expect(lines).toHaveLength(2_000);
    expect([lines[0], lines.at(-1)]).toEqual(['line 501', 'line 2500']);
  });

  it('stops reading when unmounted', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    control.logs = { streaming: true };
    const { unmount } = render(<PortalControl device={DEVICE} />);
    await waitFor(() => expect(logReads()).toHaveLength(1));
    unmount();
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(logReads()).toHaveLength(1);
  });
});

describe('PortalControl diagnostics', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows when the last bundle came in and its size, and downloads it', async () => {
    const user = userEvent.setup();
    control.diagnostics = { received_at: new Date(Date.now() - 3 * 60_000).toISOString(), bytes: 49_152 };
    const saved: Array<{ href: string; download: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) {
      saved.push({ href: this.href, download: this.download });
    });
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:diagnostics'), revokeObjectURL: vi.fn() });
    const file = 'bob-diagnostics-living-room-2026-11-26T22-31-43Z.json';
    bundle = () => new Response('{"logs":[]}', {
      status: 200, headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${file}"` },
    });
    control.online = false;
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText(/^Collected .* 48 KB$/)).toBeTruthy();
    expect(screen.getByText(/3 minutes ago/)).toBeTruthy();
    // The bundle is on the server, so it downloads while the box is offline.
    await user.click(screen.getByRole('button', { name: 'Download diagnostics' }));
    await waitFor(() => expect(saved).toEqual([{ href: 'blob:diagnostics', download: file }]));
  });

  it('a failed download says so', async () => {
    const user = userEvent.setup();
    control.diagnostics = { received_at: new Date().toISOString(), bytes: 2_000_000 };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText(/· 1.9 MB/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Download diagnostics' }));
    expect(await screen.findByText("Couldn't download the diagnostics. Try again.")).toBeTruthy();
  });

  it('before any bundle there is nothing to download; Collect asks the box for one', async () => {
    const user = userEvent.setup();
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('Nothing collected yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download diagnostics' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Collect diagnostics' }));
    expect(await screen.findByText('Living room is collecting diagnostics.')).toBeTruthy();
    expect(posted()).toEqual([{ name: 'collect_diagnostics', args: {} }]);
  });
});

describe('PortalControl recent crashes', () => {
  it('lists each crash: exception, process, frame and when', async () => {
    control.crashes = [
      { at: new Date(Date.now() - 5 * 60_000).toISOString(), process: 'ui', exception: 'IllegalStateException', frame: 'fun.openbob.box.BoxController.dispatch:240' },
      { at: new Date(Date.now() - 2 * 3_600_000).toISOString(), process: 'control', exception: 'SocketTimeoutException', frame: '' },
    ];
    render(<PortalControl device={DEVICE} />);
    const list = await screen.findByRole('list', { name: 'Recent crashes' });
    const items = within(list).getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/IllegalStateException.*Bob · fun\.openbob\.box\.BoxController\.dispatch:240.*5 minutes ago/);
    expect(items[1]).toMatch(/SocketTimeoutException.*Control service · No frame in Bob's code.*2 hours ago/);
    expect(screen.getByText(/Native crashes aren't visible to apps on Android 10/)).toBeTruthy();
  });

  it('says when there are none', async () => {
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText('No crashes recorded.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Recent crashes' })).toBeNull();
  });
});

describe('PortalControl mirror', () => {
  const jpeg = (): Response => new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), {
    status: 200, headers: { ETag: '"7"' },
  });

  afterEach(() => vi.restoreAllMocks());

  it('offers Start; starting asks for 2 fps, then shows the live picture and offers Stop', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => 'blob:mirror');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    mirrorNext = jpeg;
    replies.push(() => {
      control = { ...control, mirror: { active: true, fps: 2 } };
      return json(200, { ok: true, result: {}, ms: 40 });
    });
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByRole('heading', { name: 'Mirror' })).toBeTruthy();
    expect(screen.getByText(/A live picture of Bob's screen, 2 frames a second/)).toBeTruthy();
    expect(screen.getByText("Start the mirror to see Bob's screen.")).toBeTruthy();
    expect(mirrorReads()).toEqual([]);
    expect(off(screen.getByRole('button', { name: 'Stop mirror' }))).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Start mirror' }));
    const picture = await screen.findByRole('img', { name: "Bob's screen, live" });
    expect(picture.getAttribute('src')).toBe('blob:mirror');
    expect(createObjectURL).toHaveBeenCalled();
    expect(posted()).toEqual([{ name: 'mirror_start', args: { fps: 2 } }]);
    expect(off(screen.getByRole('button', { name: 'Stop mirror' }))).toBe(false);
    expect(off(screen.getByRole('button', { name: 'Start mirror' }))).toBe(true);
  });

  it('while the mirror is on but no frame has arrived, it says it is waiting', async () => {
    control.mirror = { active: true, fps: 1 };
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByText("Waiting for Bob's screen...")).toBeTruthy();
    expect(screen.getByText(/1 frame a second/)).toBeTruthy();
    expect(screen.queryByRole('img', { name: "Bob's screen, live" })).toBeNull();
    expect(off(screen.getByRole('button', { name: 'Start mirror' }))).toBe(true);
    expect(off(screen.getByRole('button', { name: 'Stop mirror' }))).toBe(false);
  });

  it('Stop asks the box to stop and takes the picture down', async () => {
    const user = userEvent.setup();
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:mirror'), revokeObjectURL: vi.fn() });
    control.mirror = { active: true, fps: 2 };
    mirrorNext = jpeg;
    replies.push(() => {
      control = { ...control, mirror: { active: false, fps: null }, remote: { active: false, stopped_at_box: null } };
      return json(200, { ok: true, result: {}, ms: 30 });
    });
    render(<PortalControl device={DEVICE} />);
    expect(await screen.findByRole('img', { name: "Bob's screen, live" })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Stop mirror' }));
    expect(await screen.findByText("Start the mirror to see Bob's screen.")).toBeTruthy();
    expect(screen.queryByRole('img', { name: "Bob's screen, live" })).toBeNull();
    expect(posted()).toEqual([{ name: 'mirror_stop', args: {} }]);
  });
});

describe('getControl', () => {
  it('reads a server from before v1.1 (no crashes, update, diagnostics, logs or remote) as empty', async () => {
    fetchWithAuth.mockResolvedValueOnce(json(200, { online: true, last_seen: null, status: STATUS }));
    expect(await getControl(DEVICE.id)).toEqual({
      online: true, last_seen: null, status: STATUS, crashes: [], update: null, diagnostics: null, logs: { streaming: false },
      remote: { active: false, stopped_at_box: null }, mirror: { active: false, fps: null },
    });
  });
});
