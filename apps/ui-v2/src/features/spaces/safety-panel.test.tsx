import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import type { Space } from '@/features/spaces/use-spaces';
import { SafetyPanel } from './safety-panel';
import { SPACE_GUTTER } from './space-header';

vi.mock('@/lib/auth/use-session', () => ({
  fetchWithAuth: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));

const sectionProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@astryxdesign/core/Section', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@astryxdesign/core/Section')>();
  const { createElement } = await import('react');
  return {
    ...actual,
    Section: (props: Parameters<typeof actual.Section>[0]) => {
      sectionProps.push(props as Record<string, unknown>);
      return createElement(actual.Section, props);
    },
  };
});

const SPACE: Space = {
  id: 's1',
  kind: 'group',
  name: 'Home',
  role: 'owner',
  membership_revision: 1,
  created_at: 0,
  updated_at: 0,
  members: [],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function stubFetch(routes: Record<string, (init?: RequestInit) => Response | Promise<Response>>): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const route = routes[key];
    if (!route) throw new Error(`unrouted request: ${key}`);
    return route(init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function view(overrides: Partial<{ mode: string; custom_terms: string[]; can_edit: boolean }> = {}) {
  return { space_id: 's1', mode: 'off', custom_terms: [], can_edit: true, ...overrides };
}

function renderPanel(theme: 'light' | 'dark' = 'light', width = 1280) {
  render(
    <Theme theme={neutralTheme} mode={theme}>
      <div style={{ width }}>
        <SafetyPanel space={SPACE} />
      </div>
    </Theme>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sectionProps.length = 0;
});

describe('SafetyPanel', () => {
  it('loads the space setting in an Astryx Section with the space gutter and lets an owner save custom terms', async () => {
    const fetchMock = stubFetch({
      'GET /api/spaces/s1/safety-rails': () => json(view({ mode: 'family' })),
      'PUT /api/spaces/s1/safety-rails': (init) => json(view({
        ...(JSON.parse(String(init?.body)) as { mode: string; custom_terms: string[] }),
        can_edit: true,
      })),
    });
    const user = userEvent.setup();
    renderPanel();
    expect(await screen.findByRole('heading', { level: 2, name: 'Safety rails' })).toBeTruthy();
    const section = screen.getByRole('region', { name: 'Safety rails' });
    expect(section).toBeTruthy();
    expect(sectionProps.filter((props) => props['aria-label'] === 'Safety rails').at(-1)?.padding).toBe(SPACE_GUTTER);

    await user.click(screen.getByText('Custom'));
    const terms = await screen.findByRole('textbox', { name: 'Custom terms' });
    await user.type(terms, 'spoiler\nhomework, spoiler');
    await user.click(screen.getByRole('button', { name: 'Save safety rails' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/spaces/s1/safety-rails',
      expect.objectContaining({ method: 'PUT' }),
    ));
    const put = fetchMock.mock.calls.find((call) => (call[1] as RequestInit | undefined)?.method === 'PUT');
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
      mode: 'custom', custom_terms: ['spoiler', 'homework'],
    });
    expect(await screen.findByText('Safety rails saved.')).toBeTruthy();
  });

  it('shows custom terms only for custom mode and sends no terms for family or off', async () => {
    const fetchMock = stubFetch({
      'GET /api/spaces/s1/safety-rails': () => json(view({ mode: 'custom', custom_terms: ['spoiler'] })),
      'PUT /api/spaces/s1/safety-rails': (init) => json({ ...view(), ...(JSON.parse(String(init?.body)) as object), can_edit: true }),
    });
    const user = userEvent.setup();
    renderPanel();
    expect(await screen.findByRole('textbox', { name: 'Custom terms' })).toBeTruthy();
    await user.click(screen.getByText('Family'));
    expect(screen.queryByRole('textbox', { name: 'Custom terms' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save safety rails' }));
    await waitFor(() => expect(fetchMock.mock.calls.some((call) => (call[1] as RequestInit | undefined)?.method === 'PUT')).toBe(true));
    const put = fetchMock.mock.calls.find((call) => (call[1] as RequestInit | undefined)?.method === 'PUT');
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({ mode: 'family', custom_terms: [] });
  });

  it('is read-only for a plain member: explains who can edit, disables controls, and sends no PUT', async () => {
    const fetchMock = stubFetch({
      'GET /api/spaces/s1/safety-rails': () => json(view({ can_edit: false })),
    });
    renderPanel();
    expect((await screen.findAllByText('Only owners and admins can change safety rails.')).length).toBeGreaterThan(0);
    const save = screen.getByRole('button', { name: 'Save safety rails' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // The segmented control ignores a member's click: Custom never opens the terms field.
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Custom' }));
    expect(screen.queryByRole('textbox', { name: 'Custom terms' })).toBeNull();
    expect(fetchMock.mock.calls.some((call) => (call[1] as RequestInit | undefined)?.method === 'PUT')).toBe(false);
  });

  it('shows a load error, and a save error that keeps the draft for retry', async () => {
    stubFetch({ 'GET /api/spaces/s1/safety-rails': () => json({ error: 'down' }, 503) });
    renderPanel();
    expect(await screen.findByText("Couldn't load this space's safety rails.")).toBeTruthy();
    cleanup();
    vi.unstubAllGlobals();

    stubFetch({
      'GET /api/spaces/s1/safety-rails': () => json(view()),
      'PUT /api/spaces/s1/safety-rails': () => json({ error: 'down' }, 503),
    });
    const user = userEvent.setup();
    renderPanel();
    await screen.findByRole('heading', { level: 2, name: 'Safety rails' });
    await user.click(screen.getByText('Custom'));
    const terms = await screen.findByRole('textbox', { name: 'Custom terms' });
    await user.type(terms, 'homework');
    await user.click(screen.getByRole('button', { name: 'Save safety rails' }));
    expect(await screen.findByText("That safety setting couldn't be saved. Try again.")).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Custom terms' }) as HTMLTextAreaElement).value).toBe('homework');
  });

  it.each([
    ['light', 1280],
    ['dark', 1280],
    ['light', 390],
    ['dark', 390],
  ] as const)('renders all Astryx controls in the %s theme at %ipx', async (theme, width) => {
    stubFetch({ 'GET /api/spaces/s1/safety-rails': () => json(view({ mode: 'custom', custom_terms: ['spoiler'] })) });
    renderPanel(theme, width);
    expect(await screen.findByRole('region', { name: 'Safety rails' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save safety rails' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Custom terms' })).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  });
});
