-- Bob box (apps/android) release health for row 27.1 (F-27.1 U5/U6, D18): the one release
-- per channel that is known bad, why, and the operator's last-good pointer a roll-forward
-- rebuild starts from.
--
-- Privacy: channel names, version codes/names and bounded reason codes only. No account id,
-- no device id, no free text from a device. A box's own failed health report marks the
-- installed build bad (the server records it for the operator); the report alone never
-- clears a marker, never overwrites the operator's reason or last-good pointer for the same
-- code, and never releases a fix.
--
-- A clear keeps the row as a floor (`reason = 'cleared'`, its code and time): a stale failed
-- report for that same code is ignored until the box reports a new checking window, which
-- re-opens it (`android_halt_reopen`). A newer code always supersedes the floor.
--
-- Server-only table, the firmware_ota order: 1 table, 2 constraints, 3 enable and force RLS,
-- 4 policies (NONE), 5 grants (NONE on the table), 6 grants (EXECUTE to bob_server only).
-- Idempotent.

-- 1. Table: one marker per channel, keyed by the bad release's code.
create table if not exists bob.android_release_health (
  channel                 text primary key check (channel in ('dev', 'beta', 'stable')),
  version_code            int not null check (version_code > 0 and version_code <= 2100000000),
  reason                  text not null check (reason in ('health_failed', 'bad_build', 'operator', 'cleared')),
  last_good_version_code  int null check (last_good_version_code > 0 and last_good_version_code <= 2100000000),
  last_good_version_name  text null check (last_good_version_name ~ '^[0-9A-Za-z._-]{1,32}$'),
  updated_at              timestamptz not null default now(),
  -- The last good build precedes the bad one; a roll-forward is the bad code plus one.
  constraint android_release_health_last_good check (
    (last_good_version_code is null) = (last_good_version_name is null)
    and (last_good_version_code is null or last_good_version_code < version_code)
  )
);

-- 3. RLS.
alter table bob.android_release_health enable row level security;
alter table bob.android_release_health force row level security;

-- 4. Policies: none by design.

-- 5. Grants: none. The definers below are the only way in.
revoke all on bob.android_release_health from public, anon, authenticated;

-- 6. Definers.
-- A cleared row is the floor only, never a halt: the check route offers the release again.
create or replace function bob_private.android_halt_get(p_channel text)
returns setof bob.android_release_health
language sql stable security definer set search_path = ''
as $$
  select * from bob.android_release_health where channel = p_channel and reason <> 'cleared';
$$;

-- The operator's verdict: the bad code, its reason and the last good build. Only a change is a change.
-- A later halt without a pointer keeps the one already recorded (while it still precedes the bad code):
-- a request that leaves the pointer out never erases it.
create or replace function bob_private.android_halt_set(
  p_channel text, p_version int, p_reason text, p_last_good_code int, p_last_good_name text
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
  prior_code int;
  prior_name text;
  keep_prior boolean;
begin
  select h.last_good_version_code, h.last_good_version_name
    into prior_code, prior_name
    from bob.android_release_health h
   where h.channel = p_channel;
  keep_prior := p_last_good_code is null and prior_code is not null and prior_code < p_version;
  insert into bob.android_release_health as h
    (channel, version_code, reason, last_good_version_code, last_good_version_name)
  values (
    p_channel, p_version, p_reason,
    coalesce(p_last_good_code, case when keep_prior then prior_code end),
    coalesce(p_last_good_name, case when keep_prior then prior_name end))
  on conflict (channel) do update
    set version_code = excluded.version_code,
        reason = excluded.reason,
        last_good_version_code = excluded.last_good_version_code,
        last_good_version_name = excluded.last_good_version_name,
        updated_at = now()
    where (h.version_code, h.reason, h.last_good_version_code, h.last_good_version_name)
      is distinct from (excluded.version_code, excluded.reason, excluded.last_good_version_code, excluded.last_good_version_name);
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- A box's failed health report: only ever a higher code replaces the marker (a repeated, stale or
-- cleared report is a no-op), so one old box cannot hide a newer release. The last-good pointer is
-- never written here: the operator's pointer outlives a box report. On the same code the operator's
-- reason and a cleared floor stand.
create or replace function bob_private.android_halt_mark_bad(
  p_channel text, p_version int, p_reason text
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  insert into bob.android_release_health as h (channel, version_code, reason)
  values (p_channel, p_version, p_reason)
  on conflict (channel) do update
    set version_code = excluded.version_code,
        reason = excluded.reason,
        updated_at = now()
    where h.version_code < excluded.version_code
       or (h.version_code = excluded.version_code and h.reason not in ('operator', 'cleared') and h.reason <> excluded.reason);
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- The operator's clear: its reason and pointer go, and the code stays as the floor (with its time) so
-- a stale failed report cannot recreate the marker. A second clear of the same floor is not a change.
create or replace function bob_private.android_halt_clear(p_channel text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  update bob.android_release_health h
     set reason = 'cleared',
         last_good_version_code = null,
         last_good_version_name = null,
         updated_at = now()
   where h.channel = p_channel and h.reason <> 'cleared';
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- The box's new health window on the cleared code re-opens it: a later failure can mark it again.
create or replace function bob_private.android_halt_reopen(p_channel text, p_version int)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  delete from bob.android_release_health
   where channel = p_channel and reason = 'cleared' and version_code = p_version;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- 7. Function grants: EXECUTE to the server role only.
revoke all on function bob_private.android_halt_get(text) from public, anon, authenticated;
grant execute on function bob_private.android_halt_get(text) to bob_server;
revoke all on function bob_private.android_halt_set(text, int, text, int, text) from public, anon, authenticated;
grant execute on function bob_private.android_halt_set(text, int, text, int, text) to bob_server;
revoke all on function bob_private.android_halt_mark_bad(text, int, text) from public, anon, authenticated;
grant execute on function bob_private.android_halt_mark_bad(text, int, text) to bob_server;
revoke all on function bob_private.android_halt_clear(text) from public, anon, authenticated;
grant execute on function bob_private.android_halt_clear(text) to bob_server;
revoke all on function bob_private.android_halt_reopen(text, int) from public, anon, authenticated;
grant execute on function bob_private.android_halt_reopen(text, int) to bob_server;
