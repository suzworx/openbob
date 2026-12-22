---
title: Eval scorecard
description: "Run every eval-runner suite on one named model and get a dated scorecard with confidence intervals, failures and judge errors; compare two scorecards before merging a prompt or model change."
---

`npm run eval:scorecard` runs every eval suite that uses `apps/ai/evals/eval-runner.ts`
on one named model, repeats each suite as asked, and writes a dated Markdown and JSON
scorecard. It uses only the synthetic fixtures under `apps/ai/evals/data/`, keeps the
production-key guard, and enforces a spend cap for Gateway models.

## What it measures

Each row is a suite and scorer: cases where the scorer applied, repeats, the mean
score, a 95% Wilson confidence interval over case scores, the failing cases and the
number of judge errors. Judge errors are counted separately and never treated as a
pass. A task error (the model call itself failed) counts as a failed case for every
scorer and is also reported separately.

The suites that go through `eval-runner.ts` are `advice`, `continuity`,
`helpfulness`, `memory`, `planning`, `quality`, `tools` and `voice-reply`.
Standalone profiles that do not use `eval-runner.ts` (`documents`, `pictionary` and
`picture-callers`) are listed as **not run** with the reason.

## Run it

```bash
# Local Ollama model (no API key needed)
BOB_CHAT_PROVIDER=ollama BOB_OLLAMA_BASE_URL=http://127.0.0.1:11434 \
  npm run eval:scorecard -- --model ollama:qwen3:8b --repeats 1 --spend-cap 0

# AI Gateway model (requires AI_GATEWAY_API_KEY and a positive spend cap)
npm run eval:scorecard -- --model gateway:anthropic/claude-haiku-5.5 --spend-cap 2

# Print the plan without calling a model
npm run eval:scorecard -- --model ollama:qwen3:8b --dry-run
```

The command writes `apps/ai/evals/reports/<date>-<model>.json` and `.md` (use
`--out-dir` to change the folder). For a local model it uses the Ollama native
`/api/chat` endpoint with `think: false`, one request at a time
(`BOB_EVAL_MAX_CONCURRENCY=1`), and keeps the model loaded between calls. The
judge model is the same model as the model under test. The run pins the agent's
date/time context to the run start (`BOB_EVAL_NOW`) so repeated prompts stay
cacheable on a local model; without that variable the real clock is used.

The Gateway spend cap (`--spend-cap`, passed to eval processes as
`BOB_EVAL_SPEND_CAP_USD`) meters every call from the Gateway's reported cost and
stops before the next call once the cap is reached; the scorecard carries the
remaining cap from one suite to the next; a suite that cannot start after the cap
is reached is recorded as an error. If the Gateway reports no cost, the run
fails closed rather than continuing uncapped. Local Ollama calls cost $0.
The production-key guard (`BOB_PROD_KEY_FINGERPRINT`) runs before any suite.

## Compare two scorecards

```bash
npm run eval:scorecard -- --compare apps/ai/evals/reports/old.json apps/ai/evals/reports/new.json
```

The comparison prints old and new score with its 95% interval, the change in
percentage points, newly failing and resolved cases, judge-error counts and suite
status changes. Add `--out diff.md` to write the Markdown to a file.

## Check it works

- `npm run eval:scorecard -- --model ollama:qwen3:8b --dry-run` lists the suites,
  case counts and not-run reasons without calling a model.
- `npm run eval:scorecard -- --compare a.json b.json` on two scorecards shows the
  changes.
- Unit tests cover Wilson intervals, aggregation across repeats, judge and task
  error handling, the Ollama adapter, the spend cap and the comparison:
  `apps/ai/tests/eval-scorecard.test.ts`.

## Recorded scorecard

<!-- RECORDED_SCORECARD -->

## Limits

- The numbers describe the fixed synthetic fixtures in `apps/ai/evals/data`, not
  real users or production traffic.
- Confidence intervals are Wilson 95% intervals over case scores; with `--repeats`
  greater than 1, each case is averaged across repeats before the interval is
  computed. Wide intervals mean few cases.
- Standalone profiles (`documents`, `pictionary`, `picture-callers`) are not run by
  the scorecard; they need the AI Gateway and have their own output formats.
- A local model's result depends on its hardware, quantisation and Ollama version;
  other machines will differ. Local Ollama runs are slow on CPU.
- A comparison is descriptive over fixed fixtures; overlapping intervals are not a
  significance test.
