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
without changing the returned rows or dropping recall. If the primary fails
before the hedge starts it fails fast; once the hedge is running, a primary
failure lets the hedge finish inside the same deadline.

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
The same queries and the same seeded replay delay schedule run twice in one
command: first with the hedge off (0 ms), then with the resolved default
(`BOB_MEMORY_EMBED_HEDGE_MS`). It prints both passes' p50, p95 and p99, the
fallback rate, recall@K against exact hybrid search (replay only), the extra
embedding requests the hedge made, sample size and hardware (OS/CPU/RAM/Node/
PostgreSQL version). It exits non-zero when the hedged p95 is 1200 ms or more,
when the hedged p95 is not at least 10% lower than the unhedged p95
(`--min-p95-improvement`, default 0.10), when the hedged fallback rate is above
2%, when replay recall is below 0.95, or when an other-account row leaks into a
result.

The hedge has a cost. In the `memory-bench` CI replay run on 2026-12-22
(Ubuntu runner, 4 vCPU Intel Xeon 6973P-C, 15.6 GB RAM, Node v24.24.0,
PostgreSQL 17.6, 500 measured queries, seed 1) the hedged pass made 689
embedding calls versus 500 unhedged, i.e. **189 extra requests (37.8% of
measured queries)**; the benchmark prints the measured extra-request count of
its own run. The second request is only sent when the first is still pending at
the delay.

Latest CI replay result from that run (simulated embedding delays, **not live
latency proof**; `npm run memory:bench -- --embedder=replay --queries=500` in
the `memory-bench` job, sample 500 measured queries after 25 warm-up, 10,000
target memories + 2 x 2,000 other-account rows, topK 8):

| pass | p50 | p95 | p99 | fallback | recall@8 | leaks |
| --- | --- | --- | --- | --- | --- | --- |
| unhedged (hedge 0 ms) | 467.7 ms | 1226.5 ms | 1818.4 ms | 0.20% (1/500) | 0.998 | 0 |
| hedged (500 ms) | 468.2 ms | 982.9 ms | 1276.0 ms | 0.00% (0/500) | 1.000 | 0 |

p95 was 243.5 ms (19.9%) lower than unhedged; `GO: all bounds passed`.

The two modes:

- `--embedder=replay` — synthetic query-embedding delays drawn from a log-normal
  distribution calibrated to the measured gateway embedding latency (median
  399 ms, p95 1162 ms, the earlier measurement recorded in the source comment
  of `apps/api/src/memory/retrieval.ts`); deterministic per `--seed`, with the
  same primary delays in both passes. It exercises the real retrieval function,
  the real database and the hedge, but **replay is not proof of live latency**.
- `--embedder=live` — the real AI Gateway embedder for both passes. It needs
  `AI_GATEWAY_API_KEY` in the environment or the repo-root `.env` (git-ignored;
  never pass the key on a command line) and refuses the production key
  fingerprint like the other live/test runs. Recall is **not measured or gated**
  in live mode: the synthetic memory rows carry random synthetic vectors, not
  real model embeddings, so comparing real query embeddings against them would
  mean nothing.

```bash
npm run memory:bench -- --embedder=live --queries=500
```

CI runs the replay benchmark in the `memory-bench` job on server changes (see
`.github/workflows/ci.yml`), and the `validate` summary check waits for it.

## How to check it works

The command exits 0 and prints `GO: all bounds passed` only when every stated
bound holds; any crossed bound prints `FAIL: ...` and exits 1. Unit tests for
the hedge live in `apps/api/tests/memory/memory-retrieval.test.ts`; the
benchmark's option parsing, percentile, bounds, replay distribution and replay
hedge count are covered by
`apps/api/tests/memory/memory-search-bench.test.ts`.

## Limits

- Replay mode is not live latency proof; only `--embedder=live` measures the
  real gateway, and that run needs a gateway key and has not been measured in
  CI. Live mode does not report or gate on recall (synthetic memory vectors).
- The synthetic memories use deterministic sparse 1536-dim vectors and synthetic
  text, not real embeddings or conversations; replay recall is measured against
  exact brute-force hybrid search on the same synthetic account.
- The hedge gain assumes the second request's delay is independent of the first.
  When the provider itself is slow, both requests are slow together, so the
  hedge may not help (and it adds a second request).
- The benchmark runs queries one at a time against local Postgres on one
  machine; it does not measure concurrent turns, network latency to a hosted
  database, or provider load during an incident.
- Extra cost: the second request fired for 189 of 500 measured queries (37.8%)
  in the 2026-12-22 CI `memory-bench` replay run (Ubuntu runner, 4 vCPU, Node
  v24.24.0, sample 500). Set `BOB_MEMORY_EMBED_HEDGE_MS=0` to disable it, or
  raise it to trade tail latency for fewer extra requests. The existing
  repeat-query embedding cache (`BOB_EMBED_CACHE=on`) is opt-in and stays off by
  default.
