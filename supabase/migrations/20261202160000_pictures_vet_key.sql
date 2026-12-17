-- Bob pictures vet cache (I-42.1-lat-b, docs/plans/evidence/42.1/latency-2026-12-02.md
-- option B). A repeat ask for the same query and purpose by the same account
-- reuses the already-cleared picture (no search, no fetch, no vision call),
-- within the row's 24 h life. vet_key is the sha256 hex of the purpose and the
-- normalized query, set only on a searched picture that vetted 'show' (never on
-- a saved stand-in, never on a clue, so a game answer is never stored even as a
-- hash). Reads stay owner-scoped by the existing forced RLS policy.
-- Purely additive: a nullable column and a partial index, nothing rewritten.

-- Fail fast instead of queueing behind a long transaction.
set lock_timeout = '5s';

alter table bob.pictures
  add column vet_key text check (vet_key ~ '^[0-9a-f]{64}$');

-- The repeat-ask lookup: the owner's newest live row for one key.
create index pictures_user_vet_key_idx on bob.pictures (user_id, vet_key, created_at desc)
  where vet_key is not null;

-- The CLI applies every pending file on one session: put the default back so
-- later migrations never inherit this file's 5 s limit.
reset lock_timeout;
