-- Consent-gated training-data export: one opt-in record per account and the
-- owner-only export of the account's OWN private conversations as JSONL.
-- Default off: no row means no consent, and the HTTP routes stay 404 unless
-- BOB_TRAINING_EXPORT=1. Explicit consent is recorded (with a server-side
-- version and timestamp), revocable, and checked at export time. Additive and
-- idempotent.

-- 1. Table: latest consent state per account.
create table if not exists bob.training_export_consents (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  granted          boolean not null,
  consent_version  text not null check (consent_version in ('2026-12-22')),
  granted_at       timestamptz null,
  revoked_at       timestamptz null,
  updated_at       timestamptz not null default now(),
  constraint training_export_consents_state check (
    (granted and granted_at is not null and revoked_at is null)
    or (not granted and revoked_at is not null)
  )
);

-- 2. RLS enabled and forced; only the owner sees or writes their own row.
alter table bob.training_export_consents enable row level security;
alter table bob.training_export_consents force row level security;

create policy training_export_consents_owner on bob.training_export_consents
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- 3. Grants: authenticated users through RLS; no anonymous access.
revoke all on bob.training_export_consents from public, anon, authenticated;
grant select, insert, update, delete on bob.training_export_consents to authenticated;
