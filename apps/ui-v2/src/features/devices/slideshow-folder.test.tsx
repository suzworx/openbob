import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SlideshowFolder } from './slideshow-folder';

const fetchWithAuth = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('@/lib/auth/use-session', () => ({ fetchWithAuth }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@astryxdesign/core/Toast', async (original) => ({ ...await original<typeof import('@astryxdesign/core/Toast')>(), useToast: () => toast }));

// jsdom has no modal dialogs; the AlertDialog only needs open/close to toggle the attribute.
HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement): void {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement): void {
  this.removeAttribute('open');
};

const FAMILY = '1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b';
const GARDEN = '2c3d4e5f-6071-4829-9bac-1d2e3f4a5b6c';
const LIST_URL = '/api/devices/photo-folders';
const PUT_URL = '/api/devices/photo-folders/slideshow';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function serve(put: (body: { folder_id: string | null }) => Response): void {
  fetchWithAuth.mockImplementation(async (url, init) => {
    if (url === LIST_URL) {
      return json({ folders: [
        { id: FAMILY, name: 'Family', photos: 12, slideshow: true },
        { id: GARDEN, name: 'Garden', photos: 1, slideshow: false },
      ] });
    }
    if (url === PUT_URL) return put(JSON.parse(String(init?.body)) as { folder_id: string | null });
    throw new Error(`unexpected ${String(url)}`);
  });
}

const putBodies = (): unknown[] =>
  fetchWithAuth.mock.calls.filter(([url]) => url === PUT_URL).map(([, init]) => JSON.parse(String(init?.body)) as unknown);

function renderFolder() {
  render(<SlideshowFolder isDisabled={false} />);
  return userEvent.setup();
}

const folderSelector = (): HTMLElement => screen.getByRole('combobox', { name: 'Folder' });
const isDisabled = (element: HTMLElement): boolean =>
  element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true';

beforeEach(() => { fetchWithAuth.mockReset(); toast.mockReset(); });

describe('SlideshowFolder (row 40.4)', () => {
  it('lists All photos and each folder with its photo count, the slideshow folder chosen', async () => {
    serve((body) => json(body));
    const user = renderFolder();
    await waitFor(() => expect(folderSelector().textContent).toContain('Family'));
    await user.click(folderSelector());
    expect(await screen.findByRole('option', { name: /All photos/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Family.*12 photos/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Garden.*1 photo$/ })).toBeTruthy();
  });

  it('picking a folder sends the PUT with its id', async () => {
    serve((body) => json(body));
    const user = renderFolder();
    await waitFor(() => expect(folderSelector().textContent).toContain('Family'));
    await user.click(folderSelector());
    await user.click(await screen.findByRole('option', { name: /Garden/ }));
    expect(putBodies()).toEqual([{ folder_id: GARDEN }]);
    await waitFor(() => expect(folderSelector().textContent).toContain('Garden'));
  });

  it('All photos sends null', async () => {
    serve((body) => json(body));
    const user = renderFolder();
    await waitFor(() => expect(folderSelector().textContent).toContain('Family'));
    await user.click(folderSelector());
    await user.click(await screen.findByRole('option', { name: /All photos/ }));
    expect(putBodies()).toEqual([{ folder_id: null }]);
  });

  it('a failed save shows a kind toast and puts the previous choice back', async () => {
    serve(() => json({ error: 'nope' }, 500));
    const user = renderFolder();
    await waitFor(() => expect(folderSelector().textContent).toContain('Family'));
    await user.click(folderSelector());
    await user.click(await screen.findByRole('option', { name: /Garden/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', body: expect.stringMatching(/slideshow folder/) })));
    expect(JSON.stringify(toast.mock.calls)).not.toContain('Garden');
    await waitFor(() => expect(folderSelector().textContent).toContain('Family'));
  });

  it('a failed folder list keeps the Selector off with a kind line, and never sends a PUT', async () => {
    fetchWithAuth.mockImplementation(async (url) => (url === LIST_URL ? json({ error: 'down' }, 500) : json({ folder_id: null })));
    renderFolder();
    expect(await screen.findByText("Couldn't load your folders. Reload the page to try again.")).toBeTruthy();
    expect(isDisabled(folderSelector())).toBe(true);
    expect(putBodies()).toEqual([]);
  });

  it('while a save is in flight the Selector is off, so a second change cannot start', async () => {
    let release: (response: Response) => void = () => undefined;
    serve(() => { throw new Error('replaced below'); });
    const listed = fetchWithAuth.getMockImplementation();
    if (!listed) throw new Error('serve() installs the listing mock');
    fetchWithAuth.mockImplementation(async (url, init) => (url === PUT_URL
      ? new Promise<Response>((resolve) => { release = resolve; })
      : listed(url, init)));
    const user = renderFolder();
    await waitFor(() => expect(folderSelector().textContent).toContain('Family'));
    await user.click(folderSelector());
    await user.click(await screen.findByRole('option', { name: /Garden/ }));
    await waitFor(() => expect(isDisabled(folderSelector())).toBe(true));
    release(json({ folder_id: GARDEN }));
    await waitFor(() => expect(isDisabled(folderSelector())).toBe(false));
    expect(putBodies()).toEqual([{ folder_id: GARDEN }]);
  });
});

type Row = { id: string; name: string; photos: number; slideshow: boolean };
const BABY = '3d4e5f60-7182-4930-8cbd-2e3f4a5b6c7d';

/** A stateful server: GET lists `rows`, POST answers `create`, DELETE drops the row (204) or 404s. */
function serveFolders(rows: Row[], create: (name: string) => Response = (name) => {
  rows.push({ id: BABY, name, photos: 0, slideshow: false });
  return json({ folder: { id: BABY, name } }, 201);
}): void {
  fetchWithAuth.mockImplementation(async (url, init) => {
    const method = init?.method ?? 'GET';
    if (url === LIST_URL && method === 'GET') return json({ folders: rows.map((row) => ({ ...row })) });
    if (url === LIST_URL && method === 'POST') return create((JSON.parse(String(init?.body)) as { name: string }).name);
    if (method === 'DELETE') {
      const index = rows.findIndex((row) => url === `${LIST_URL}/${row.id}`);
      if (index < 0) return json({ error: { code: 'not_found' } }, 404);
      rows.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected ${method} ${String(url)}`);
  });
}

const calls = (method: string): string[] =>
  fetchWithAuth.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method).map(([url]) => String(url));
const folderList = (): HTMLElement => screen.getByRole('list', { name: 'Photo folders' });
const newFolderInput = (): HTMLElement => screen.getByRole('textbox', { name: 'New folder' });
const newFolderButton = (): HTMLElement => screen.getByRole('button', { name: 'Add folder' });

describe('Photo folder list (row 40.4, D-40.4-d2)', () => {
  it('lists each folder with its photo count', async () => {
    serveFolders([
      { id: FAMILY, name: 'Family', photos: 12, slideshow: true },
      { id: GARDEN, name: 'Garden', photos: 1, slideshow: false },
    ]);
    renderFolder();
    await waitFor(() => expect(within(folderList()).getByText('Family')).toBeTruthy());
    expect(within(folderList()).getByText('12 photos')).toBeTruthy();
    expect(within(folderList()).getByText('Garden')).toBeTruthy();
    expect(within(folderList()).getByText('1 photo')).toBeTruthy();
  });

  it('shows the empty state when there are no folders', async () => {
    serveFolders([]);
    renderFolder();
    expect(await screen.findByText('No folders yet')).toBeTruthy();
    expect(screen.getByText("Make one here or say 'Hey Bob, make a folder called Baby'.")).toBeTruthy();
  });

  it('New folder POSTs the name, then the list and the Selector both show it', async () => {
    serveFolders([]);
    const user = renderFolder();
    await screen.findByText(/No folders yet/);
    await user.type(newFolderInput(), 'Baby');
    await user.click(newFolderButton());
    await waitFor(() => expect(within(folderList()).getByText('Baby')).toBeTruthy());
    expect(fetchWithAuth.mock.calls.find(([url, init]) => url === LIST_URL && init?.method === 'POST')?.[1]?.body).toBe(JSON.stringify({ name: 'Baby' }));
    expect((newFolderInput() as HTMLInputElement).value).toBe('');
    await user.click(folderSelector());
    expect(await screen.findByRole('option', { name: /Baby/ })).toBeTruthy();
  });

  it('a name that exists says so kindly (200), a full list says so (409), a bad name says so (400)', async () => {
    const rows: Row[] = [{ id: FAMILY, name: 'Family', photos: 12, slideshow: false }];
    let reply = json({ folder: { id: FAMILY, name: 'Family' } }, 200);
    serveFolders(rows, () => reply);
    const user = renderFolder();
    await waitFor(() => expect(within(folderList()).getByText('Family')).toBeTruthy());
    await user.type(newFolderInput(), 'family');
    await user.click(newFolderButton());
    expect(await screen.findByText('You already have that folder.')).toBeTruthy();

    reply = json({ error: { code: 'limit' } }, 409);
    await user.click(newFolderButton());
    expect(await screen.findByText("You have as many folders as there's room for. Delete one first.")).toBeTruthy();

    reply = json({ error: { code: 'invalid_request' } }, 400);
    await user.click(newFolderButton());
    expect(await screen.findByText('Folder names are 1 to 40 characters.')).toBeTruthy();
    expect(JSON.stringify(toast.mock.calls)).not.toContain('family');
  });

  it('delete asks first, then DELETEs; the list drops it and the Selector falls back to All photos', async () => {
    serveFolders([
      { id: BABY, name: 'Baby', photos: 3, slideshow: true },
      { id: GARDEN, name: 'Garden', photos: 1, slideshow: false },
    ]);
    const user = renderFolder();
    await waitFor(() => expect(folderSelector().textContent).toContain('Baby'));
    await user.click(screen.getByRole('button', { name: 'Delete Baby' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete Baby?' });
    expect(within(dialog).getByText('The photos stay in your library.')).toBeTruthy();
    expect(calls('DELETE')).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(within(folderList()).queryByText('Baby')).toBeNull());
    expect(calls('DELETE')).toEqual([`${LIST_URL}/${BABY}`]);
    await waitFor(() => expect(folderSelector().textContent).toContain('All photos'));
  });

  it('a failed delete (404: gone by voice) shows the toast and refetches, so the stale row goes', async () => {
    const rows: Row[] = [
      { id: BABY, name: 'Baby', photos: 3, slideshow: false },
      { id: GARDEN, name: 'Garden', photos: 1, slideshow: false },
    ];
    serveFolders(rows);
    const user = renderFolder();
    await waitFor(() => expect(within(folderList()).getByText('Baby')).toBeTruthy());
    rows.splice(0, 1); // deleted elsewhere, e.g. "Hey Bob, delete the Baby folder"
    await user.click(screen.getByRole('button', { name: 'Delete Baby' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete Baby?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', uniqueID: 'photo-folder-delete' })));
    await waitFor(() => expect(within(folderList()).queryByText('Baby')).toBeNull());
    expect(within(folderList()).getByText('Garden')).toBeTruthy();
    expect(calls('DELETE')).toEqual([`${LIST_URL}/${BABY}`]);
  });

  it('a network failure on create shows the toast and keeps the typed name', async () => {
    serveFolders([], () => { throw new TypeError('network down'); });
    const user = renderFolder();
    await screen.findByText(/No folders yet/);
    await user.type(newFolderInput(), 'Baby');
    await user.click(newFolderButton());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', uniqueID: 'photo-folder-create' })));
    expect(JSON.stringify(toast.mock.calls)).not.toContain('Baby');
    expect((newFolderInput() as HTMLInputElement).value).toBe('Baby');
  });

  it('an empty or whitespace-only name sends no POST', async () => {
    serveFolders([]);
    const user = renderFolder();
    await screen.findByText(/No folders yet/);
    await user.click(newFolderButton());
    await user.type(newFolderInput(), '   ');
    await user.click(newFolderButton());
    expect(await screen.findByText('Folder names are 1 to 40 characters.')).toBeTruthy();
    expect(calls('POST')).toEqual([]);
  });
});
