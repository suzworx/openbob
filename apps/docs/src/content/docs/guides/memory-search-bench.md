---
title: Benchmark memory search latency
description: "Run the memory search p95 benchmark against local Postgres with pgvector: seeds 10,000 synthetic memories, runs 500 queries through the real retrieval function, and reports latency, fallback rate and recall."
---

Memory search runs a query embedding through the AI Gateway, then a hybrid
full-text + pgvector search. The real retrieval function (`startMemoryRetrieval`
in `apps/api/src/memory/retrieval.ts`) now hedges the query embedding: a second
identical request starts after `BOB_MEMORY_EMBED_HEDGE_MS` (code default 500 ms,
`0` disables it), the first success wins and the other request is aborted. The
overall timeout stays at 2500 ms as a ceiling; the hedge is what lowers the tail
without changing the returned rows or dropping recall.

## Run it

The benchmark command is `npm run memory:bench` (source:
`apps/api/scripts/memory-search-bench.ts`). It needs the local Supabase Postgres
stack with pgvector; it uses a template copy connected as `bob_server` and runs
all reads and writes under `withUser` (real role and forced RLS).

```bash
npm run memory:bench -- --embedder=replay --queries=500
```

Defaults: 10,000 synthetic memories for the target account, 2 other accounts
with 2,000 rows each, 25 warm-up queries, then 500 measured queries, top-K 8.
It prints mode, sample size, hardware (OS/CPU/RAM/Node/PostgreSQL version), p50,
p95, p99, fallback rate, recall@K against exact hybrid search, and exits
non-zero when p95 is 1200 ms or more, fallback rate is above 2%, recall is below
0.95, or an other-account row leaks into a result.

The two modes:

- `--embedder=replay` — synthetic query-embedding delays drawn from a log-normal
  distribution calibrated to the measured gateway embedding latency (median
  399 ms, p95 1162 ms); deterministic per `--seed`. It exercises the real
  retrieval function, the real database and the hedge, but **replay is not proof
  of live latency**.
- `--embedder=live` — the real AI Gateway embedder. It needs
  `AI_GATEWAY_API_KEY` in the environment or the repo-root `.env` (git-ignored;
  never pass the key on a command line) and refuses the production key
  fingerprint like the other live/test runs:

```bash
npm run memory:bench -- --embedder=live --queries=500
```

CI runs the replay benchmark in the `memory-bench` job on server changes (see
`.github/workflows/ci.yml`).

## How to check it works

The command exits 0 and prints `GO: all bounds passed` only when every stated
bound holds; any crossed bound prints `FAIL: ...` and exits 1. Unit tests for
the hedge live in `apps/api/tests/memory/memory-retrieval.test.ts`; the
benchmark's option parsing, percentile, bounds and replay distribution are
covered by `apps/api/tests/memory/memory-search-bench.test.ts`.

## Limits

- Replay mode is not live latency proof; only `--embedder=live` measures the
  real gateway, and that run needs a gateway key and has not been measured in
  CI.
- The synthetic memories use deterministic sparse 1536-dim vectors and synthetic
  text, not real embeddings or conversations; recall is measured against exact
  brute-force hybrid search on the same synthetic account.
- The benchmark runs queries one at a time against local Postgres on one
  machine; it does not measure concurrent turns, network latency to a hosted
  database, or provider load during an incident.
- A hedge doubles query-embedding requests whenever the first attempt is still
  running at the delay (about the slow part of the distribution); set
  `BOB_MEMORY_EMBED_HEDGE_MS=0` to disable it, or raise it to trade tail latency
  for fewer extra requests. The existing repeat-query embedding cache
  (`BOB_EMBED_CACHE=on`) is opt-in and stays off by default.
