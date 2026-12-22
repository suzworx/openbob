-- Per-space safety rails: one setting per space (off, family, custom), read by
-- members and edited only by owners/admins. Default off (no row means off).
-- The deterministic checks and the optional NeMo Guardrails hook run on the
-- server; no text, prompt, tool argument or tool result is stored here.

set lock_timeout = '5s';

create table bob.space_safety_rails (
  space_id uuid primary key references bob.spaces(id) on delete cascade,
  mode text not null default 'off' check (mode in ('off', 'family', 'custom')),
  custom_terms text[] not null default '{}' check (cardinality(custom_terms) <= 20),
  updated_at timestamptz not null default now()
);

alter table bob.space_safety_rails enable row level security;
alter table bob.space_safety_rails force row level security;

create policy space_safety_rails_read on bob.space_safety_rails
  for select to authenticated
  using (bob_private.is_space_member(space_id));

create policy space_safety_rails_admin on bob.space_safety_rails
  for all to authenticated
  using (bob_private.is_space_owner_or_admin(space_id))
  with check (bob_private.is_space_owner_or_admin(space_id));

-- bob_server reaches the table through its membership of authenticated
-- (20260911233109_bob_init.sql), under the policies above.
revoke all on bob.space_safety_rails from public, anon, authenticated;
grant select, insert, update on bob.space_safety_rails to authenticated;

reset lock_timeout;
