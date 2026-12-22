---
title: Compare models with the bench
description: "Run the same synthetic prompts and tool tasks across several models and compare time to first token, inter-chunk gaps, throughput, cost and eval scores."
---

`npm run bench:models` runs one fixed set of synthetic tasks across a list of
models with repeats, then prints and saves the numbers needed to choose a
model for Bob.

| What it records | Definition |
| --- | --- |
| Time to first token (TTFT) | Request start to the first streamed text event; includes prompt processing |
| Inter-chunk latency | Per call, nearest-rank p50 and p95 of gaps between streamed text events (chunks, not tokens: gateways batch tokens) |
| Output tokens per second | Provider-reported output tokens divided by the whole call wall time (includes TTFT) |
| Cost | USD from `BOB_COST_RATES` (see `docs/observability.md`); local Ollama calls are $0 with no provider billing |
| Eval scores | The repo's existing deterministic scorers: voice-reply rules on synthetic prompts and tool-selection rules (`firstToolMatch`, `noToolFalseCall`, `toolArgsMatch`, `overCall`) on synthetic tool fixtures |

The fixture is the sample unit. Repeats of one fixture are averaged first
because at temperature 0 with a fixed seed they are near-copies; means, medians,
ranges and 95% confidence intervals are then computed over fixtures (Student t
with df = n - 1 for latency and rate means at every sample size, Wilson for
score pass rates). Reports show both counts, for example `19 fixtures x 2
repeats`, and the JSON keeps one numeric row per call (no prompt or output
text) so the aggregates can be recomputed without calling the models again.

## Run it

```bash
# Show the plan without calling any model
npm run bench:models -- --dry-run --models ollama:qwen3:8b,ollama:gemma3:4b

# Local Ollama models (no AI Gateway key needed), two repeats, save JSON + Markdown
npm run bench:models -- \
  --models ollama:qwen3:8b,ollama:gemma3:4b \
  --repeats 2 --suite all --prompt-samples 19 --tool-samples 20 \
  --spend-cap 0 \
  --out tools/model-bench/reports/report.json \
  --md tools/model-bench/reports/report.md
```

`--prompt-samples 19` uses every fixture in `voice-reply.json` (the file has 19);
asking for more clamps to those 19. Each local model gets one warm-up call before
measurement, excluded from the report.

The server URL defaults to `http://127.0.0.1:11434`; use `--ollama-url` for
another host. If the GPU backend is unavailable, start Ollama CPU-only
(`OLLAMA_VULKAN=0 OLLAMA_LLM_LIBRARY=cpu ollama serve`). Each local model gets
one warm-up call before measurement, excluded from the report.

The committed example run is
[`tools/model-bench/reports/2026-12-22-ollama-cpu.md`](https://github.com/suzworx/openbob/blob/main/tools/model-bench/reports/2026-12-22-ollama-cpu.md)
with its JSON alongside: qwen3:8b and gemma3:4b on CPU (AMD Ryzen 7 8745HS,
8 physical cores / 16 logical threads, 27.8 GiB visible RAM), all 19 voice
prompts and 20 tool tasks, 2 repeats (39 fixtures x 2 = 78 calls per model).
That run reports TTFT both as the per-fixture mean with median and range and
split into the first pass (repeat 1) and second pass (repeat 2). Because the
bench runs every task once before starting the second pass, the split is a
pass-order measurement, not an isolated prompt-cache measurement; read both
passes and the overall median/range when judging TTFT. With this many fixtures,
only the speed difference is supported; the score columns are descriptive and
do not rank the models.

## Task protocol and models

- **Models**: `ollama:<name>` (local Ollama `/api/chat`) or
  `gateway:<provider/model>` (AI Gateway). The same tasks, system text,
  decoding (`temperature 0`, `seed 42`, `max_output_tokens 160`, `num_ctx
  4096`) and repeat count are used for every model.
- **Prompts** are evenly spaced fixtures from
  `apps/ai/evals/data/voice-reply.json` (19 available; `--prompt-samples` above
  19 uses all 19), scored with the same deterministic rules as
  `voice-reply.eval.ts`.
- **Tool tasks** are fixtures from `apps/ai/evals/data/tools.json` (balanced
  across categories) whose expected tool is in a fixed six-tool menu
  (`set_timer`, `create_reminder`, `list_reminders`, `remember`, `list_tasks`,
  `create_task`). Every model answers with one JSON object
  `{"tool": "<name or null>", "arguments": {...}}`, parsed and scored with the
  existing deterministic tool scorers. This one prompt protocol is used for
  every model because Ollama's gemma3:4b does not support native tool calling;
  the bench never executes tools.

## Cost cap and safety

- **Spend cap**: `--spend-cap <usd>` (default `0`). A priced gateway call stops
  the run once the accumulated cost reaches the cap; the check runs before the
  next call, so one in-flight call can carry the total past the cap by at most
  its own cost. Gateway models need `input_tokens` and `output_tokens` rates in
  `BOB_COST_RATES` or the run refuses before calling them. Free local Ollama
  calls are never stopped by a $0 cap.
- **Production-key guard**: the command calls the repo's
  `refuseProductionKey()` before any work (even `--dry-run`), so a key matching
  `BOB_PROD_KEY_FINGERPRINT` is refused unless `BOB_ALLOW_PROD_KEY=1`.
- **Dry run**: `--dry-run` prints models, task counts, pricing and the cap; it
  never calls a model and requires no `--out`.

## Limits

- Repeats are averaged per fixture before analysis, so the fixture count is the
  sample size. At temperature 0 repeats are near-copies; increasing `--repeats`
  does not add independent samples, and increasing fixture counts is the way to
  narrow intervals. `voice-reply.json` has 19 fixtures in total, so 19 is the
  maximum prompt fixture count.
- TTFT is split into the first pass (repeat 1) and second pass (repeat 2) and
  also reported as a per-fixture mean with median and range. Because the bench
  runs all tasks once before the second pass, the split is a pass-order
  measurement, not an isolated prompt-cache measurement; read both passes and
  the overall statistics before comparing TTFT.
- With 19 prompts and 20 tool tasks, latency/throughput differences may be
  visible but score differences are not enough to say one model is better at the
  tasks; treat score tables as descriptive only.
- Token counts are provider-reported; local tokens per second are wall time at
  the server host, not device-side audio timing.
- Judge-based suites (`continuity`, `quality`) are not run here because they
  need a separate gateway judge and add cost.
- The committed report is one machine on one date; rerun for your hardware.
