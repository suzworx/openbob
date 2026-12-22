---
title: Roll out the memory gate
description: "Run the memory gate in shadow mode, measure would-skip and missed-memory rates at several thresholds, and decide go/no-go before switching it on; includes rollback."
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

- `gate_score` — the gate probability, 0..1 rounded to two decimals;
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
something) and missed-memory rate (missed / would-skip turns). The stated bounds
are: at least **60** shadow records, would-skip rate at least **10%**, and
missed-memory rate at most **2%**. The command exits non-zero on `NO-GO`.

The deterministic end-to-end proof drives 60 balanced labelled synthetic turns
(30 memory-worthy, 30 noise) through the real `createMemoryExtractionWorker` in
shadow mode, then runs the same report reader on the worker's journal lines:

```bash
npm run memory:gate-shadow-eval
```

Measured 2026-12-22 on the Windows dev PC (Node v24.13.1, sample 60 synthetic
turns, deterministic label-driven gate/extractor doubles, no model call):
threshold 0.20 gave 30/60 would-skip (50.0%), 30 extraction calls saved, 0
missed memories (0.0%) -> `GO`; threshold 0.30 gave 34/60 would-skip (56.7%)
and 4 missed memories (11.8%) -> `NO-GO`. This proves the worker, shadow record,
telemetry and report wiring, not live model accuracy.

## Rollout steps and rollback

1. Keep `BOB_MEMORY_GATE=off` until you are ready.
2. Set `BOB_MEMORY_GATE=shadow` and restart; confirm
   `v2.memory_gate_config { mode: "shadow" }` in the journal.
3. Collect at least 60 shadow records on real traffic, then run the report.
4. Use a candidate threshold with a `GO` line (review missed memory and the
   extra gate call cost); only then decide to set `BOB_MEMORY_GATE=on`.
5. Roll back by setting `BOB_MEMORY_GATE=off` (or unsetting it) and restarting.
   No migration or data change is needed: already stored memories stay as they
   are, shadow records remain readable in the journal, and an invalid value is
   reported and falls back to `off`.

## Limits

- Shadow mode adds one evaluation-model call per extracted turn and saves no
  extractor call; `on` is what saves calls. The gate model receives the turn
  text and has no zero-data-retention guarantee here.
- The report reads one journal file as given; rotated journal generations are
  not read automatically.
- Missed-memory rate is measured among would-skip turns, not all turns. The
  synthetic proof uses deterministic doubles, so it does not measure how the
  evaluation model scores real turns.
- The gate's score is a probability from one model call; thresholds are a
  trade-off, and a wrong skip can lose a memory.
