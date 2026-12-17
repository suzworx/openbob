-- Bob OS (the Portal Bob box, docs/plans/portal-bob-os-plan.md): this unit's schema. Its one data change, the photo
-- flag's backfill, is the next file (20261129120000_bob_os_photo_backfill.sql).
--
-- 1. Device settings: mic_off, silent, dnd_until, personality, the night schedule, notification privacy, the ambient
--    slideshow and its photo source (sections 6, 16, 18, 19, 2.2), as one jsonb object on the device's own row (one
--    row per owner: a column, never a table), holding only the keys the web or the box has set. The API fills in the
--    defaults and validates every key with Zod at the boundary (apps/api/src/devices/settings.ts OsSettingsSchema).
--    The box reports mic_off, silent, dnd_until and personality in device_state; the rest are set from the web. A
--    device with none stored and no live hello cap 'os_settings' is refused them (409 os_settings_unsupported), so
--    only Bob OS boxes ever hold any.
-- 2. Pending keys: the keys a web settings change left for the device to take (settings-store.ts pendingKeys). A
--    reconnect resends only these, never the whole stored set, so a resend never undoes what the device changed on its
--    own: a Bob box whose mic was turned off by touch while offline stays off (section 5). Cleared with pending_push
--    when the device confirms or overrides the change.
-- 3. The photo flag: a message whose selected version holds an image part (Bob's selfie, an owner's chat upload), set
--    when the message is written and again whenever a new version is selected, a regenerated or cut reply
--    (apps/api/src/conversations/store.ts with schemas.ts holdsPhoto). The Bob box's slideshow lists and serves flagged
--    messages only (apps/api/src/devices/ambient.ts), through the partial index on the owner's newest photos.
--
-- Schema only, so the exclusive locks are brief: each column's constant default is stored in the catalog, not written
-- to the rows, and the index build reads only the message rows themselves, none flagged yet, never the parts. The
-- backfill, which reads every selected version's parts, runs in its own transaction after this one has released them.
-- The running server never reads the columns before this lands.
-- Reversible:
--   drop index if exists bob.messages_photo_created_idx;
--   alter table bob.messages drop column if exists photo;
--   alter table bob.devices drop column if exists pending_keys, drop column if exists os_settings;
-- RLS is unchanged: the devices and messages policies and their table-level select grants cover the new columns. The
-- column-level update grants match the other settings columns (20261020100000_device_wake_word.sql) and the other
-- message flags (interrupted, 20260915210000_voice_interrupted.sql): a new selected version updates photo, and
-- authenticated inserts messages table-wide (20260911233109_bob_init.sql). Not personal data beyond the message
-- itself: erase_account deletes the messages, and its settings reset
-- leaves os_settings and pending_keys as it leaves wake_word (the erased account's devices are revoked).

-- 1. Device settings.
alter table bob.devices
  add column if not exists os_settings jsonb not null default '{}'::jsonb
    constraint devices_os_settings_object check (jsonb_typeof(os_settings) = 'object');

-- 2. Pending keys.
alter table bob.devices
  add column if not exists pending_keys text[] not null default '{}'::text[];

grant update (os_settings, pending_keys) on bob.devices to authenticated;

-- 3. The photo flag and the slideshow's index (an owner's newest photos).
alter table bob.messages
  add column if not exists photo boolean not null default false;

grant update (photo) on bob.messages to authenticated;

create index if not exists messages_photo_created_idx
  on bob.messages (user_id, created_at desc)
  where photo;
