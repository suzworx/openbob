import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { GamesSettingsSection, QUIET_HOURS_SAVE_DELAY_MS, type GameSettings } from './account-games-section';

vi.mock('@/lib/auth/use-session', () => ({
  fetchWithAuth: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));

const SAVED: GameSettings = {
  enabled: true,
  kidsMode: true,
  maxBand: 'kid',
  allowedGames: ['trivia'],
  dailyLimitMinutes: 45,
  quietHours: null,
};
const GAMES = [
  { id: 'trivia', title: 'Trivia', bands: ['kid', 'grown'] },
  { id: 'pictionary', title: 'Pictionary', bands: ['kid'] },
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function stubFetch(patchStatus = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if ((init?.method ?? 'GET') === 'GET') return json({ settings: SAVED, games: GAMES });
    if (patchStatus !== 200) return json({ error: 'invalid_request' }, patchStatus);
    const patch = JSON.parse(String(init?.body)) as Partial<GameSettings>;
    return json({ settings: { ...SAVED, ...patch } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** A server that keeps what it saved and answers each PATCH only when the test releases it. */
function stubSlowServer(): { patches: Array<Partial<GameSettings>>; release: () => void } {
  let saved: GameSettings = { ...SAVED };
  const waiting: Array<() => void> = [];
  const patches: Array<Partial<GameSettings>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if ((init?.method ?? 'GET') === 'GET') return json({ settings: saved, games: GAMES });
      const patch = JSON.parse(String(init?.body)) as Partial<GameSettings>;
      patches.push(patch);
      await new Promise<void>((resolve) => waiting.push(resolve));
      saved = { ...saved, ...patch };
      return json({ settings: saved });
    }),
  );
  return { patches, release: () => waiting.shift()?.() };
}

function patchBodies(fetchMock: ReturnType<typeof vi.fn>): Array<Partial<GameSettings>> {
  return fetchMock.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Partial<GameSettings>);
}

function renderSection(): void {
  render(
    <Theme theme={neutralTheme} mode="system">
      <GamesSettingsSection />
    </Theme>,
  );
}

function checked(name: string): boolean {
  return (screen.getByRole('checkbox', { name }) as HTMLInputElement).checked;
}

describe('GamesSettingsSection', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists one checkbox per game from the server, checked when allowed', async () => {
    stubFetch();
    renderSection();
    await screen.findByRole('checkbox', { name: 'Pictionary' });
    expect(checked('Trivia')).toBe(true);
    expect(checked('Pictionary')).toBe(false);
    expect((screen.getByRole('switch', { name: 'Games' }) as HTMLInputElement).checked).toBe(true);
  });

  it('toggling Pictionary sends a PATCH whose allowedGames includes it, then shows it saved', async () => {
    const fetchMock = stubFetch();
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole('checkbox', { name: 'Pictionary' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
    const patch = fetchMock.mock.calls.find(([, i]) => i?.method === 'PATCH');
    expect(String(patch?.[0])).toBe('/api/game-settings');
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ allowedGames: ['trivia', 'pictionary'] });
    await waitFor(() => expect(checked('Pictionary')).toBe(true));
  });

  it('a failed save puts the checkbox back and says so', async () => {
    stubFetch(400);
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole('checkbox', { name: 'Pictionary' }));
    await screen.findByText("Couldn't save that setting. Try again.");
    expect(checked('Pictionary')).toBe(false);
  });

  it('turning games off saves enabled false', async () => {
    const fetchMock = stubFetch();
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole('switch', { name: 'Games' }));
    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([, i]) => i?.method === 'PATCH');
      expect(patch && JSON.parse(String(patch[1]?.body))).toEqual({ enabled: false });
    });
  });

  it('two quick toggles save one after the other and both stay on screen', async () => {
    const server = stubSlowServer();
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole('checkbox', { name: 'Pictionary' }));
    await user.click(screen.getByRole('checkbox', { name: 'Trivia' }));
    await waitFor(() => expect(server.patches).toHaveLength(1));
    expect(checked('Pictionary')).toBe(true);
    expect(checked('Trivia')).toBe(false);
    act(() => server.release());
    await waitFor(() => expect(server.patches).toHaveLength(2));
    // The first reply (Trivia still allowed) must not undo the second toggle.
    expect(checked('Trivia')).toBe(false);
    act(() => server.release());
    await waitFor(() => expect(screen.queryByText("Couldn't save that setting. Try again.")).toBeNull());
    expect(server.patches).toEqual([
      { allowedGames: ['trivia', 'pictionary'] },
      { allowedGames: ['pictionary'] },
    ]);
    await waitFor(() => expect(checked('Pictionary')).toBe(true));
    expect(checked('Trivia')).toBe(false);
  });

  it('stepping a quiet-hours time sends one PATCH after the last step', async () => {
    const fetchMock = stubFetch();
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole('switch', { name: 'Quiet hours' }));
    await waitFor(() => expect(patchBodies(fetchMock)).toHaveLength(1));
    const time = screen.getByLabelText('Quiet from');
    await user.click(time);
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(patchBodies(fetchMock)).toHaveLength(1);
    await waitFor(() => expect(patchBodies(fetchMock)).toHaveLength(2), {
      timeout: QUIET_HOURS_SAVE_DELAY_MS * 4,
    });
    expect(patchBodies(fetchMock)[1]).toEqual({ quietHours: { start: '20:03', end: '07:00' } });
  });
});
