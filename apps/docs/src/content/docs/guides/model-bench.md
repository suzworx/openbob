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

Every result carries its sample size and a 95% confidence interval: Student t
for latency and rate means, Wilson for binary score rates.

## Run it

```bash
# Show the plan without calling any model
npm run bench:models -- --dry-run --models ollama:qwen3:8b,ollama:gemma3:4b

# Local Ollama models (no AI Gateway key needed), two repeats, save JSON + Markdown
npm run bench:models -- \
  --models ollama:qwen3:8b,ollama:gemma3:4b \
  --repeats 2 --suite all --prompt-samples 6 --tool-samples 6 \
  --spend-cap 0 \
  --out tools/model-bench/reports/report.json \
  --md tools/model-bench/reports/report.md
```

The server URL defaults to `http://127.0.0.1:11434`; use `--ollama-url` for
another host. If the GPU backend is unavailable, start Ollama CPU-only
(`OLLAMA_VULKAN=0 OLLAMA_LLM_LIBRARY=cpu ollama serve`). Each local model gets
one warm-up call before measurement, excluded from the report.

The committed example run is
[`tools/model-bench/reports/2026-12-22-ollama-cpu.md`](https://github.com/suzworx/openbob/blob/main/tools/model-bench/reports/2026-12-22-ollama-cpu.md)
with its JSON alongside: qwen3:8b and gemma3:4b on CPU (AMD Ryzen 7 8745HS,
8 cores / 16 threads, 32 GB RAM), 6 prompts and 6 tool tasks, 2 repeats.

## Task protocol and models

- **Models**: `ollama:<name>` (local Ollama `/api/chat`) or
  `gateway:<provider/model>` (AI Gateway). The same tasks, system text,
  decoding (`temperature 0`, `seed 42`, `max_output_tokens 160`, `num_ctx
  4096`) and repeat count are used for every model.
- **Prompts** are six evenly spaced fixtures from
  `apps/ai/evals/data/voice-reply.json`, scored with the same deterministic
  rules as `voice-reply.eval.ts`.
- **Tool tasks** are six fixtures from `apps/ai/evals/data/tools.json` (balanced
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

- The report aggregates calls; CIs treat calls as independent even though
  repeated calls on one fixture are not. Small sample sizes (6 prompts, 6 tool
  tasks) give wide intervals; use `--prompt-samples`/`--tool-samples` and
  `--repeats` for narrower ones.
- Token counts are provider-reported; local tokens per second are wall time at
  the server host, not device-side audio timing.
- Judge-based suites (`continuity`, `quality`) are not run here because they
  need a separate gateway judge and add cost.
- The committed report is one machine on one date; rerun for your hardware.
