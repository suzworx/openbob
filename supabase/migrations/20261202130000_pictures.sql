-- Bob pictures (I-42.5-a, plan section 42.5). Images that passed the vision
-- check, cached so the server re-serves them to the Bob box by id with the
-- device token: the source host's URL never reaches the box, and a repeat
-- costs no search and no vision call. Rows live 24 h (O53): the store calls
-- bob_private.purge_expired_pictures with its TTL on every insert, and reads
-- ignore older rows, so an unpurged row is never served. The plan names the column
-- jpeg; sources give JPEG, PNG or WebP, so the bytes keep their content_type.
-- Purely additive: a new table and a new function, nothing existing altered.

-- Fail fast instead of queueing behind a long transaction.
set lock_timeout = '5s';

create table bob.pictures (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  image        bytea not null check (octet_length(image) between 1 and 2097152),
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  caption      text not null check (char_length(caption) <= 60),
  source       text not null check (char_length(source) <= 40),
  created_at   timestamptz not null default now()
);

-- The FK lookup for the auth.users cascade and account erasure.
create index pictures_user_id_idx on bob.pictures (user_id);
-- The 24 h purge scans by age.
create index pictures_created_at_idx on bob.pictures (created_at);

alter table bob.pictures enable row level security;
alter table bob.pictures force row level security;
create policy pictures_owner on bob.pictures for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- bob_server reaches the table through its membership of authenticated
-- (20260911233109_bob_init.sql), under the owner policy. No update: a
-- picture is written once.
revoke all on bob.pictures from public, anon, authenticated;
grant select, insert, delete on bob.pictures to authenticated;

-- The purge crosses accounts, which the owner policy hides, so it follows the
-- server-only definer precedent (purge_account_notifications): runs as the
-- migration owner, and only bob_server may call it. The store passes the
-- TTL (devices/pictures/store.ts owns it). Bounded to the 500 oldest expired
-- rows per call, skipping rows another purge holds, so concurrent inserts
-- never queue behind one long delete.
create or replace function bob_private.purge_expired_pictures(p_ttl_hours integer)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if p_ttl_hours is null or p_ttl_hours < 1 then
    raise exception 'purge_expired_pictures: p_ttl_hours must be >= 1';
  end if;
  delete from bob.pictures
   where id in (
     select id from bob.pictures
      where created_at < now() - make_interval(hours => p_ttl_hours)
      order by created_at
      limit 500
      for update skip locked
   );
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function bob_private.purge_expired_pictures(integer) from public, anon, authenticated;
grant execute on function bob_private.purge_expired_pictures(integer) to bob_server;

-- The CLI applies every pending file on one session: put the default back so
-- later migrations never inherit this file's 5 s limit.
reset lock_timeout;
