// photo_folder (D-40.4-c): each action over the store, an unknown name listing the names, kind limit and exists lines,
// and a journal line with no folder name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tool } from 'ai';
import { createDeviceTools } from '@bob/ai';
import type { Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const store = vi.hoisted(() => ({
  listPhotoFolders: vi.fn(),
  createPhotoFolder: vi.fn(),
  addNewestPhoto: vi.fn(),
  setSlideshowFolder: vi.fn(),
}));
vi.mock('../../src/devices/photo-folders.ts', async (original) => ({ ...(await original<object>()), ...store }));

const { photoFolderCallback } = await import('../../src/devices/photo-folder-tool.ts');

const db = {} as Db;
const FOLDERS = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Baby', photos: 3, slideshow: false },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Beach trip', photos: 0, slideshow: false },
];
const journal: Array<Record<string, unknown>> = [];

function tool(): Tool {
  const noop = (): never => { throw new Error('unused'); };
  const tools = createDeviceTools(
    { setVolume: noop, setMode: noop, express: noop, ui: noop, photoFolder: photoFolderCallback(db, 'u1') },
    { uiTargets: [{ id: 'home', label: 'Home' }] },
  );
  return tools.photo_folder!;
}

async function run(action: 'create' | 'add' | 'play', name: string): Promise<{ ok: boolean; message?: string; reason?: string }> {
  return (tool().execute as (input: unknown, options: unknown) => Promise<{ ok: boolean; message?: string; reason?: string }>)(
    { action, name }, { toolCallId: 't', messages: [] },
  );
}

beforeEach(() => {
  journal.length = 0;
  setJournalSink((line) => journal.push(JSON.parse(line) as Record<string, unknown>));
  store.listPhotoFolders.mockResolvedValue(FOLDERS);
});
afterEach(() => {
  vi.resetAllMocks();
  setJournalSink(null);
});

describe('photo_folder', () => {
  it('is not offered without a bound store, nor without a Bob box catalog (a Cardputer)', () => {
    const noop = (): never => { throw new Error('unused'); };
    expect(createDeviceTools({ setVolume: noop, setMode: noop, express: noop, ui: noop }, { uiTargets: [{ id: 'home', label: 'Home' }] }).photo_folder).toBeUndefined();
    expect(createDeviceTools({ setVolume: noop, setMode: noop, express: noop, photoFolder: photoFolderCallback(db, 'u1') }).photo_folder).toBeUndefined();
    expect(tool().description!.length).toBeLessThanOrEqual(200);
  });

  it('create makes the folder', async () => {
    store.createPhotoFolder.mockResolvedValue({ status: 'created', folder: { id: 'x', name: 'Baby' } });
    expect(await run('create', 'Baby')).toEqual({ ok: true, message: 'Made a folder called Baby.' });
    expect(store.createPhotoFolder).toHaveBeenCalledWith(db, 'u1', 'Baby');
  });

  it('create says kindly the folder already exists', async () => {
    store.createPhotoFolder.mockResolvedValue({ status: 'exists', folder: { id: 'x', name: 'Baby' } });
    expect(await run('create', 'baby')).toEqual({ ok: true, message: 'You already have Baby, so it is ready to use.' });
  });

  it('create at the limit is a kind refusal, not an error', async () => {
    store.createPhotoFolder.mockResolvedValue({ status: 'limit' });
    const out = await run('create', 'Cats');
    expect(out.ok).toBe(false);
    expect(out.reason).toBe("You have as many folders as there's room for: an old one can be removed on the web first.");
  });

  it('add puts the newest photo in the folder named, ignoring case and spacing', async () => {
    store.addNewestPhoto.mockResolvedValue({ status: 'added', photos: 4 });
    expect(await run('add', '  baby ')).toEqual({ ok: true, message: 'Added your newest photo to Baby.' });
    expect(store.addNewestPhoto).toHaveBeenCalledWith(db, 'u1', 'Baby');
  });

  it('add with no photo yet offers a selfie', async () => {
    store.addNewestPhoto.mockResolvedValue({ status: 'no_photo' });
    expect((await run('add', 'Baby')).reason).toMatch(/no photo to add yet/);
  });

  it('an unknown name lists the existing names and never guesses', async () => {
    const out = await run('add', 'Bab');
    expect(out).toEqual({ ok: false, reason: 'No folder with that name. The folders are: Baby, Beach trip. Ask which one; never pick one yourself.' });
    expect(store.addNewestPhoto).not.toHaveBeenCalled();
    store.listPhotoFolders.mockResolvedValue([]);
    expect((await run('play', 'Baby')).reason).toBe('There are no photo folders yet: offer to make one.');
    expect(store.setSlideshowFolder).not.toHaveBeenCalled();
  });

  it('play sets the slideshow folder and tells the model to open the slideshow with device_ui', async () => {
    store.setSlideshowFolder.mockResolvedValue(true);
    const out = await run('play', 'Baby');
    expect(store.setSlideshowFolder).toHaveBeenCalledWith(db, 'u1', FOLDERS[0]!.id);
    expect(out.ok).toBe(true);
    expect(out.message).toContain('device_ui with target app:media:gallery and value slideshow');
  });

  it('play on an empty folder says it has no photos yet', async () => {
    const out = await run('play', 'Beach trip');
    expect(out).toEqual({ ok: false, reason: 'Beach trip has no photos yet: offer to add the newest photo to it.' });
    expect(store.setSlideshowFolder).not.toHaveBeenCalled();
  });

  it('an invalid create (past the schema) throws and journals failed, never reads as not found', async () => {
    store.createPhotoFolder.mockResolvedValue({ status: 'invalid' });
    await expect(photoFolderCallback(db, 'u1')({ action: 'create', name: 'x' })).rejects.toThrow('invalid folder name');
    expect(journal.filter((line) => line.event === 'v2.photo_folder').map(({ action, result }) => ({ action, result })))
      .toEqual([{ action: 'create', result: 'failed' }]);
    expect((await run('create', 'x')).ok).toBe(false);
  });

  it('journals only the action and result, never a folder name', async () => {
    store.setSlideshowFolder.mockResolvedValue(true);
    await run('play', 'Baby');
    await run('add', 'Nope');
    const lines = journal.filter((line) => line.event === 'v2.photo_folder');
    expect(lines.map(({ action, result }) => ({ action, result }))).toEqual([
      { action: 'play', result: 'playing' }, { action: 'add', result: 'not_found' },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/Baby|Beach|Nope/);
  });
});
