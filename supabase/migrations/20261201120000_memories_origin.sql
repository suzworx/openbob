-- Bob memories: origin (D-13.3-b3). Which write path made a row: the
-- explicit `remember` tool, async extraction, or the manual create route.
-- "Forget that" deletes the newest row `remember` wrote in the conversation,
-- never a newer row the extractor wrote. Additive and nullable: rows written
-- before this column existed stay null; no backfill, RLS and grants unchanged.
--
-- The writer probes for this column before sending it, because production
-- applies migrations only from CI after merge (apps/api/src/memory/space-column.ts).

-- Fail fast instead of queueing every memory read behind ACCESS EXCLUSIVE
-- while a long transaction holds the table.
set lock_timeout = '5s';

alter table bob.memories
  add column if not exists origin text null check (origin in ('remember', 'extract', 'manual'));

-- The CLI applies every pending file on one session: put the default back so
-- later migrations never inherit this file's 5 s limit.
reset lock_timeout;
