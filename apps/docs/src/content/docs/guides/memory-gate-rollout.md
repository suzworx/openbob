---
title: Roll out the memory gate
description: "Run the memory gate in shadow mode, measure would-skip and missed-memory rates at several thresholds with a 95% Wilson upper bound, and decide go/no-go before switching it on; includes rollback."
---

The memory gate scores a finished turn with an evaluation model to decide
whether background memory extraction is worth calling. `BOB_MEMORY_GATE` has
three modes; **the default is `off` and the gate is not switched on anywhere in
this repository**:

- `off` — the gate is never built or called.
- `shadow` — the gate scores every turn and extraction still runs; the worker
  records what the gate would have done next to what extraction actually
  stored.
- `on` — a score below `MEMORY_GATE_THRESHOLD` (0.2) skips extraction and marks
  the turn done.

The gate sends the turn text to its evaluation model
(`BOB_MEMORY_GATE_MODEL`, default `typesafe-ai/jev`), so it stays opt-in. A
gate error or the 5 s timeout fails open (the turn is extracted as if the gate
were off). The score is also recorded as `gate_score` on the existing memory
journal events.

## How to turn on shadow

Set these in the environment or the repo-root `.env` (git-ignored), then
restart the server:

```bash
BOB_MEMORY_GATE=shadow
BOB_MEMORY_GATE_MODEL=typesafe-ai/jev
```

Startup journals `v2.memory_gate_config` with the live mode
(`{ mode: "shadow", invalid_value: false }`). An unknown `BOB_MEMORY_GATE` value
is reported at startup (`invalid_value: true` plus a console error) and treated
as `off`; it is never treated as off silently. Leave the default unset or `off`
for normal use.

## What shadow records

Each shadow-scored turn writes one `v2.memory_gate_shadow` journal event with
counts and scores only, never turn or memory text:

- `gate_score` — the gate probability, 0..1 stored at four decimals (so 0.196 is
  kept as 0.196 and counts as a would-skip at 0.20; the existing
  `v2.memory_extracted.gate_score` stays at two decimals for compatibility);
- `threshold` — the current `MEMORY_GATE_THRESHOLD` (0.2);
- `would_skip` — `gate_score < threshold`, i.e. what `on` would skip;
- `extracted_stored` / `stored_ops` — whether extraction really stored an
  `add`, `update` or `supersede` op, and how many.

Neutral telemetry (no vendor name) also receives `memory.gate.score` (a 0..100
histogram), `memory.gate.would_skip`, `memory.gate.missed_memory` and, in `on`
mode, `memory.gate.enforced_skipped`.

## Check it and report

`npm run memory:gate-report` reads the journal and prints the table at several
thresholds (0.05, 0.10, 0.20, 0.30, 0.40, 0.50 by default), then a go / no-go
line at the candidate threshold (default 0.20):

```bash
npm run memory:gate-report -- --journal=data/v2-journal.log
npm run memory:gate-report -- --journal=path/to/journal.log --threshold=0.3
```

For each threshold it shows would-skip (turns with score below the threshold,
and their share of all shadow records), extraction calls saved (the same count:
what `on` would skip), missed memory (would-skip turns where extraction stored
something), missed-memory rate (missed / would-skip turns) and the **upper bound
of the 95% Wilson score confidence interval** for that rate (z = 1.959964,
95% two-sided confidence, stated in the section below the table). The journal's
recorded threshold values are printed too; records carrying different thresholds
are marked `MIXED` and fail go/no-go instead of being averaged silently.

The stated bounds at the candidate threshold are: at least **60** shadow
records, would-skip rate at least **10%**, and the missed-memory **95% Wilson
upper bound at most 2%** (the raw missed-memory rate is shown beside it). The
command exits non-zero on `NO-GO`.

Because the bound uses the upper confidence limit, a small sample cannot pass on
"zero misses": with 0 misses, 189 would-skip turns are needed for the Wilson 95%
upper bound to reach 2% (188 still gives 2.004%). A 60-record sample with 30
would-skip turns and no misses only bounds the rate below about 11%.

The deterministic end-to-end proof drives **400 balanced labelled synthetic
turns** (200 memory-worthy, 200 noise) through the real
`createMemoryExtractionWorker` in shadow mode, then runs the same report reader
on the worker's journal lines:

```bash
npm run memory:gate-shadow-eval
```

The synthetic turns use ten memory phrases and ten noise phrases, each with a
counter (for example a preference phrase and a short-question phrase). Measured
2026-12-22 on the Windows dev PC (Node v24.13.1, sample 400 synthetic turns,
deterministic label-driven gate/extractor doubles, no model call): threshold
0.20 gave 200/400 would-skip (50.0%), 200 extraction calls saved, 0 missed
memories (0.0%, 95% Wilson upper bound 1.9%) -> `GO`; threshold 0.30 gave
228/400 would-skip (57.0%), 28 missed memories (12.3%, 95% Wilson upper bound
17.2%) -> `NO-GO`. This proves the worker, shadow record, telemetry and report
wiring, not live model accuracy.

## Rollout steps and rollback

1. Keep `BOB_MEMORY_GATE=off` until you are ready.
2. Set `BOB_MEMORY_GATE=shadow` and restart; confirm
   `v2.memory_gate_config { mode: "shadow" }` in the journal.
3. Collect enough shadow records that the report's 95% Wilson upper bound clears
   the 2% bound at your candidate threshold: with 0 misses that needs 189
   would-skip turns, about 400 balanced turns. A 60-record sample is only a first
   look and cannot give `GO` on zero misses.
4. Use a candidate threshold with a `GO` line (review missed memory, mixed
   thresholds, and the extra gate call cost); only then decide to set
   `BOB_MEMORY_GATE=on`.
5. Roll back by setting `BOB_MEMORY_GATE=off` (or unsetting it) and restarting.
   No migration or data change is needed: already stored memories stay as they
   are, shadow records remain readable in the journal, and an invalid value is
   reported and falls back to `off`.

## Limits

- Shadow mode adds one evaluation-model call per extracted turn and saves no
  extractor call; `on` is what saves calls. The gate model receives the turn
  text and has no zero-data-retention guarantee here.
- The report reads one journal file as given; rotated journal generations are
  not read automatically. Records with mixed recorded threshold values are
  flagged and fail go/no-go.
- Missed-memory rate is measured among would-skip turns, not all turns, and the
  go/no-go bound is the 95% Wilson upper confidence limit rather than the point
  estimate. The synthetic proof uses deterministic doubles, so it does not
  measure how the evaluation model scores real turns.
- The gate's score is a probability from one model call; thresholds are a
  trade-off, and a wrong skip can lose a memory.
