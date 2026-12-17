import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VoicePhrases } from './voice-phrases';
import type { OsSettings } from './devices-api';

const fetchWithAuth = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('@/lib/auth/use-session', () => ({ fetchWithAuth }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@astryxdesign/core/Toast', async (original) => ({ ...await original<typeof import('@astryxdesign/core/Toast')>(), useToast: () => toast }));

const OS: OsSettings = { notification_privacy: 'full', personality: 'cheerful' };
const DEVICE = { id: 'dev-1', name: 'Bob', os_settings: OS };
const CATALOG = {
  id: 'dev-1', connected: true, guest: false,
  targets: [
    { id: 'home', label: 'Home', phrases: ['go home'] },
    { id: 'settings.volume', label: 'Volume', phrases: ['volume'] },
  ],
};

function catalog(body: object, patch?: () => Promise<Response>): void {
  fetchWithAuth.mockImplementation(async (input, init) => {
    if (init?.method === 'PATCH') {
      if (patch !== undefined) return patch();
      return new Response(JSON.stringify({ settings: {}, os_settings: { ...OS, ...JSON.parse(String(init.body)) }, delivered: true, pending: true }));
    }
    if (String(input) !== '/api/devices/dev-1/voice-catalog') return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(body));
  });
}

beforeEach(() => { fetchWithAuth.mockReset(); toast.mockReset(); });

const patches = (): Array<{ voice_commands: { aliases: Record<string, string[]>; disabled: string[] } }> =>
  fetchWithAuth.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(String(init?.body)));

/** Resolves the PATCH held in flight; fails loudly when no save was started. */
function releaseSave(release: (() => void) | undefined): void {
  if (release === undefined) throw new Error('no save in flight');
  release();
}

describe('VoicePhrases', () => {
  it('lists each target with its phrases', async () => {
    catalog(CATALOG);
    render(<VoicePhrases device={DEVICE} onSaved={vi.fn()} />);
    expect(await screen.findByText('"go home"')).toBeTruthy();
    expect(screen.getByText('"volume"')).toBeTruthy();
    expect(screen.queryByText(/guest/i)).toBeNull();
  });

  it('saves a new phrase as an alias, and turning a target off as disabled', async () => {
    catalog(CATALOG);
    const onSaved = vi.fn();
    render(<VoicePhrases device={DEVICE} onSaved={onSaved} />);
    const input = await screen.findByLabelText('Another way to say it, for Home');
    await userEvent.type(input, 'take me home{Enter}');
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(patches()[0]).toEqual({ voice_commands: { aliases: { home: ['take me home'] }, disabled: [] } });
    expect(await screen.findByText('take me home')).toBeTruthy();

    await userEvent.click(screen.getByLabelText('Voice for Volume'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(patches().at(-1)?.voice_commands.disabled).toEqual(['settings.volume']);
  });

  it('warns when a phrase already goes to another target, and does not save it', async () => {
    catalog(CATALOG);
    render(<VoicePhrases device={DEVICE} onSaved={vi.fn()} />);
    await userEvent.type(await screen.findByLabelText('Another way to say it, for Home'), ' Volume {Enter}');
    expect(await screen.findByText('That one already goes to Volume.')).toBeTruthy();
    expect(fetchWithAuth.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('says so in one line when the box is in guest mode', async () => {
    catalog({ ...CATALOG, guest: true, targets: [CATALOG.targets[0]] });
    render(<VoicePhrases device={DEVICE} onSaved={vi.fn()} />);
    expect(await screen.findByText('A guest is using Bob, so only guest phrases show.')).toBeTruthy();
  });

  it("names the box in the guest line", async () => {
    catalog({ ...CATALOG, guest: true, targets: [CATALOG.targets[0]] });
    render(<VoicePhrases device={{ ...DEVICE, name: 'Kitchen' }} onSaved={vi.fn()} />);
    expect(await screen.findByText('A guest is using Kitchen, so only guest phrases show.')).toBeTruthy();
  });

  it('shows a short empty state when the box is offline', async () => {
    catalog({ id: 'dev-1', connected: false, guest: false, targets: [] });
    render(<VoicePhrases device={DEVICE} onSaved={vi.fn()} />);
    expect(await screen.findByText('Bob is offline')).toBeTruthy();
  });

  it('reverts a failed save and says so kindly', async () => {
    catalog(CATALOG, async () => new Response('{}', { status: 500 }));
    const onSaved = vi.fn();
    render(<VoicePhrases device={DEVICE} onSaved={onSaved} />);
    await userEvent.type(await screen.findByLabelText('Another way to say it, for Home'), 'take me home{Enter}');
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ body: "Couldn't save that. Try again in a moment.", type: 'error' })));
    expect(screen.queryByText('take me home')).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('clamps a phrase to 40 characters', async () => {
    catalog(CATALOG);
    render(<VoicePhrases device={DEVICE} onSaved={vi.fn()} />);
    const input = await screen.findByLabelText<HTMLInputElement>('Another way to say it, for Home');
    await userEvent.type(input, 'a'.repeat(45));
    expect(input.value).toBe('a'.repeat(40));
  });

  it('says so at five of your own phrases instead of dropping one', async () => {
    const own = ['one', 'two', 'three', 'four', 'five'];
    catalog(CATALOG);
    render(<VoicePhrases device={{ ...DEVICE, os_settings: { ...OS, voice_commands: { aliases: { home: own }, disabled: [] } } }} onSaved={vi.fn()} />);
    expect(await screen.findByText("You've added 5 already. Remove one to add another.")).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Another way to say it, for Home'), 'six{Enter}');
    expect(patches()).toEqual([]);
    for (const p of own) expect(screen.getByText(p)).toBeTruthy();
  });

  it("removes one of the owner's phrases, and the last one removes the target's entry", async () => {
    catalog(CATALOG);
    const onSaved = vi.fn();
    render(<VoicePhrases device={{ ...DEVICE, os_settings: { ...OS, voice_commands: { aliases: { home: ['take me home', 'homeward'] }, disabled: [] } } }} onSaved={onSaved} />);
    await userEvent.click(await screen.findByRole('button', { name: /take me home/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(patches()[0]?.voice_commands.aliases).toEqual({ home: ['homeward'] });
    expect(screen.queryByText('take me home')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /homeward/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(patches()[1]?.voice_commands.aliases).toEqual({});
    // The box's own phrases have no remove control.
    expect(screen.queryByRole('button', { name: /go home/ })).toBeNull();
  });

  it('saves one at a time, so two quick changes both persist', async () => {
    let release: (() => void) | undefined;
    catalog(CATALOG, () => new Promise<Response>((resolve) => {
      release = () => resolve(new Response(JSON.stringify({ settings: {}, os_settings: OS, delivered: true, pending: true })));
    }));
    const onSaved = vi.fn();
    render(<VoicePhrases device={DEVICE} onSaved={onSaved} />);
    await userEvent.type(await screen.findByLabelText('Another way to say it, for Home'), 'take me home{Enter}');
    await waitFor(() => expect(patches()).toHaveLength(1));
    // While the first save is in flight the other controls wait, so no second save can overtake it.
    await userEvent.click(screen.getByLabelText('Voice for Volume'));
    expect(patches()).toHaveLength(1);
    releaseSave(release);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByLabelText('Voice for Volume'));
    await waitFor(() => expect(patches()).toHaveLength(2));
    releaseSave(release);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(patches()[1]).toEqual({ voice_commands: { aliases: { home: ['take me home'] }, disabled: ['settings.volume'] } });
  });
  it('keeps the field editable during a save, so typing straight after Enter is kept', async () => {
    let release: (() => void) | undefined;
    catalog(CATALOG, () => new Promise<Response>((resolve) => {
      release = () => resolve(new Response(JSON.stringify({ settings: {}, os_settings: { ...OS, voice_commands: { aliases: { home: ['take me home'] }, disabled: [] } }, delivered: true, pending: true })));
    }));
    const onSaved = vi.fn();
    render(<VoicePhrases device={DEVICE} onSaved={onSaved} />);
    const input = await screen.findByLabelText<HTMLInputElement>('Another way to say it, for Home');
    await userEvent.type(input, 'take me home{Enter}');
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(input.disabled).toBe(false);
    await userEvent.type(input, 'homeward');
    expect(input.value).toBe('homeward');
    releaseSave(release);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(input.value).toBe('homeward');
  });

  it('puts the phrase back in the field when the add fails', async () => {
    catalog(CATALOG, async () => new Response('{}', { status: 500 }));
    render(<VoicePhrases device={DEVICE} onSaved={vi.fn()} />);
    const input = await screen.findByLabelText<HTMLInputElement>('Another way to say it, for Home');
    await userEvent.type(input, 'take me home{Enter}');
    await waitFor(() => expect(toast).toHaveBeenCalled());
    await waitFor(() => expect(input.value).toBe('take me home'));
  });

  it('keeps the draft when Enter is pressed while another save is in flight', async () => {
    let release: (() => void) | undefined;
    catalog(CATALOG, () => new Promise<Response>((resolve) => {
      release = () => resolve(new Response(JSON.stringify({ settings: {}, os_settings: OS, delivered: true, pending: true })));
    }));
    const onSaved = vi.fn();
    render(<VoicePhrases device={DEVICE} onSaved={onSaved} />);
    await userEvent.type(await screen.findByLabelText('Another way to say it, for Home'), 'take me home{Enter}');
    await waitFor(() => expect(patches()).toHaveLength(1));
    const volume = screen.getByLabelText<HTMLInputElement>('Another way to say it, for Volume');
    await userEvent.type(volume, 'louder{Enter}');
    expect(volume.value).toBe('louder');
    expect(patches()).toHaveLength(1);
    releaseSave(release);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(volume.value).toBe('louder');
  });
});
