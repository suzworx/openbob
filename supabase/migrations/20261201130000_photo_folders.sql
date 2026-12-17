-- Bob photo folders (D-40.4-b0, row 40.4). A user groups their chat photos
-- into named folders; at most one folder per user feeds the Bob box slideshow.
-- message_ids holds message ids (bob.messages.id is text), newest first; the
-- store prunes to the cap, the check is the backstop. Purely additive: a new
-- table, no data changes, nothing existing is altered.

-- Fail fast instead of queueing behind a long transaction.
set lock_timeout = '5s';

create table bob.photo_folders (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 40),
  message_ids text[] not null default '{}' check (cardinality(message_ids) <= 500),
  slideshow   boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One name per user, case-insensitively; it also serves the per-user lookup.
create unique index photo_folders_user_name_key on bob.photo_folders (user_id, lower(name));
-- At most one slideshow folder per user.
create unique index photo_folders_user_slideshow_key on bob.photo_folders (user_id) where slideshow;

alter table bob.photo_folders enable row level security;
alter table bob.photo_folders force row level security;
create policy photo_folders_owner on bob.photo_folders for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- bob_server reaches the table through its membership of authenticated
-- (20260911233109_bob_init.sql), under the owner policy.
revoke all on bob.photo_folders from public, anon, authenticated;
grant select, insert, update, delete on bob.photo_folders to authenticated;

-- The CLI applies every pending file on one session: put the default back so
-- later migrations never inherit this file's 5 s limit.
reset lock_timeout;
