import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack } from '@astryxdesign/core/HStack';
import { List, ListItem } from '@astryxdesign/core/List';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import {
  createPhotoFolder, deletePhotoFolder, listPhotoFolders, setSlideshowFolder, type CreatePhotoFolderResult, type PhotoFolder,
} from './devices-api';

/** The Selector's value for "no folder": the server reads it as null. */
const ALL_PHOTOS = 'all';

const LOAD_FAILED = "Couldn't load your folders. Reload the page to try again.";
/** The store's limit (apps/api/src/devices/photo-folders.ts): names are trimmed to 1..40 characters. */
const NAME_MAX = 40;

/** The kind line under "New folder" for each refusal; 'created' and 'failed' have none (a toast covers 'failed'). */
const CREATE_MESSAGES: Partial<Record<CreatePhotoFolderResult, string>> = {
  exists: 'You already have that folder.',
  limit: "You have as many folders as there's room for. Delete one first.",
  invalid: 'Folder names are 1 to 40 characters.',
};

const photoCount = (photos: number): string => `${photos} ${photos === 1 ? 'photo' : 'photos'}`;

/**
 * Row 40.4: which of the owner's photo folders feeds the Bob box slideshow, or all photos, and the folders
 * themselves (D-40.4-d2): a list with each folder's photo count, a delete behind a confirm, and "New folder".
 * The Selector and the list share one folder list, refetched after every create or delete, so they never
 * disagree. One request runs at a time: every control is off while one is in flight. Folder names are never logged.
 */
export function SlideshowFolder({ isDisabled }: { isDisabled: boolean }): ReactElement {
  const toast = useToast();
  const [folders, setFolders] = useState<PhotoFolder[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [value, setValue] = useState(ALL_PHOTOS);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [createMessage, setCreateMessage] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState<PhotoFolder | null>(null);
  // The dialog title keeps the last name while it animates closed (deleting is already null then).
  const [deleteName, setDeleteName] = useState('');
  const [creating, setCreating] = useState(false);
  const live = useRef(true);
  // Kept from the previous render (React's documented pattern), so the title survives the close animation.
  if (deleting !== null && deleting.name !== deleteName) setDeleteName(deleting.name);

  const load = useCallback(async (): Promise<void> => {
    try {
      const list = await listPhotoFolders();
      if (!live.current) return;
      setFolders(list);
      setLoadFailed(false);
      setValue(list.find((folder) => folder.slideshow)?.id ?? ALL_PHOTOS);
    } catch {
      if (live.current) setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void load();
    return () => { live.current = false; };
  }, [load]);

  const choose = async (next: string): Promise<void> => {
    // Without the list the stored folder is unknown: a save could clear it, so none is sent.
    if (folders === null || busy) return;
    const previous = value;
    setValue(next);
    setBusy(true);
    const ok = await setSlideshowFolder(next === ALL_PHOTOS ? null : next);
    setBusy(false);
    if (!ok) {
      setValue(previous);
      toast({ body: "Couldn't change the slideshow folder. Bob kept the last one; try again.", type: 'error', isAutoHide: true, uniqueID: 'slideshow-folder' });
    }
  };

  const create = async (): Promise<void> => {
    const name = draft.trim();
    if (busy || folders === null) return;
    if (name === '') { setCreateMessage(CREATE_MESSAGES.invalid); return; }
    setBusy(true);
    setCreating(true);
    setCreateMessage(undefined);
    const result = await createPhotoFolder(name);
    if (result === 'created') {
      setDraft('');
      await load();
    } else if (result === 'failed') {
      toast({ body: "Couldn't make that folder. Try again in a moment.", type: 'error', isAutoHide: true, uniqueID: 'photo-folder-create' });
    } else {
      setCreateMessage(CREATE_MESSAGES[result]);
    }
    setCreating(false);
    setBusy(false);
  };

  const remove = async (folder: PhotoFolder): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const ok = await deletePhotoFolder(folder.id);
    // Refetch on failure too: a 404 means it went elsewhere (e.g. by voice), so the stale row must go.
    await load();
    if (!ok) toast({ body: "Couldn't delete that folder. Try again in a moment.", type: 'error', isAutoHide: true, uniqueID: 'photo-folder-delete' });
    setBusy(false);
    setDeleting(null);
  };

  const off = isDisabled || folders === null || busy;
  const options = [
    { value: ALL_PHOTOS, label: 'All photos' },
    ...(folders ?? []).map((folder) => ({ value: folder.id, label: folder.name, description: photoCount(folder.photos) })),
  ];
  return (
    <>
      <Selector
        label="Folder"
        description={loadFailed ? LOAD_FAILED : 'The photo folder the slideshow shows.'}
        options={options}
        value={value}
        isDisabled={off}
        isLoading={(folders === null && !loadFailed) || busy}
        onChange={(next) => void choose(next)}
      />
      {folders !== null && folders.length === 0 ? (
        <EmptyState isCompact headingLevel={3} title="No folders yet" description="Make one here or say 'Hey Bob, make a folder called Baby'." />
      ) : null}
      {folders !== null && folders.length > 0 ? (
        <List hasDividers density="compact" header={<Text weight="semibold">Photo folders</Text>}>
          {folders.map((folder) => (
            <ListItem
              key={folder.id}
              label={folder.name}
              description={<Text color="secondary">{photoCount(folder.photos)}</Text>}
              endContent={
                <Button label={`Delete ${folder.name}`} size="sm" variant="ghost" isDisabled={off} onClick={() => setDeleting(folder)}>
                  Delete
                </Button>
              }
            />
          ))}
        </List>
      ) : null}
      <HStack gap={2} vAlign="end">
        <TextInput
          label="New folder"
          value={draft}
          placeholder="Baby"
          isDisabled={isDisabled || folders === null}
          // TextInput has no maxLength prop; clamp to what the store keeps.
          onChange={(next) => { setDraft(next.slice(0, NAME_MAX)); setCreateMessage(undefined); }}
          onEnter={() => void create()}
          status={createMessage === undefined ? undefined : { type: 'warning', message: createMessage }}
          statusVariant="detached"
        />
        <Button label="Add folder" isDisabled={off} isLoading={creating} onClick={() => void create()} />
      </HStack>
      <AlertDialog
        isOpen={deleting !== null}
        onOpenChange={(open) => { if (!open && !busy) setDeleting(null); }}
        title={`Delete ${deleteName}?`}
        description="The photos stay in your library."
        actionLabel="Delete"
        isActionLoading={busy}
        onAction={() => { if (deleting !== null) void remove(deleting); }}
      />
    </>
  );
}
