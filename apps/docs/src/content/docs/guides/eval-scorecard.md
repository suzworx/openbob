---
title: Eval scorecard
description: "Run selected eval-runner suites on one named model and get a dated scorecard with fixture-level confidence intervals, failures and judge errors; resume an interrupted run and compare two scorecards before merging a prompt or model change."
---

`npm run eval:scorecard` runs eval suites that use `apps/ai/evals/eval-runner.ts`
on one named model, repeats each suite as asked, and writes a dated Markdown and JSON
scorecard. It uses only the synthetic fixtures under `apps/ai/evals/data/`, keeps the
production-key guard, and enforces a spend cap for Gateway models.

The judge is the same model as the one under test. That is stated at the top of every
scorecard, and the results are split into two tables — **rule-scored** rows and
**model-judged** rows — which are never merged into one overall score.

## What it measures

Each row is a suite and scorer with:

- **Fixtures**: the distinct fixtures behind the score. Repeats and duplicated
  executions of one fixture (for example `helpfulness` runs its 10 fixtures 4 times
  per reply style, and `planning` runs each fixture in text and voice) are averaged
  into one fixture mean first.
- **Observations**: the raw scored rows, duplicates and repeats included.
- **Score**: the mean of the per-fixture means.
- **95% CI and CI method**: Wilson intervals over fixtures, used only when every
  fixture mean is 0 or 1. Fractional fixture means (graded judge scores, or repeats
  averaged into fractions) use a seeded bootstrap over fixtures (2,000 resamples,
  seed 20261222); the method is named in the table. Intervals are never computed over
  raw observations, so repeats cannot make an interval look narrower than the
  fixture count supports.
- **Failures** and **judge errors**: judge errors are counted separately and never
  treated as a pass. A task error (the model call itself failed) counts as a failed
  fixture for every scorer and is also reported separately.

The suites that go through `eval-runner.ts` are `advice`, `continuity`,
`helpfulness`, `memory`, `planning`, `quality`, `tools` and `voice-reply`.
Standalone profiles that do not use `eval-runner.ts` (`documents`, `pictionary` and
`picture-callers`) are listed as **not run** with the reason.

## Run it

```bash
# Local Ollama model (no API key needed)
npm run eval:scorecard -- --model ollama:qwen3:8b --repeats 1 --spend-cap 0

# Only some suites (comma-separated; unknown names are rejected, suites left
# out are listed as "not run: not selected")
npm run eval:scorecard -- --model ollama:qwen3:8b --repeats 1 --spend-cap 0 \
  --suites advice,continuity,planning,quality,voice-reply

# AI Gateway model (requires AI_GATEWAY_API_KEY and a positive spend cap)
npm run eval:scorecard -- --model gateway:anthropic/claude-haiku-5.5 --spend-cap 2

# Print the plan without calling a model
npm run eval:scorecard -- --model ollama:qwen3:8b --dry-run --suites advice,planning
```

The command writes `apps/ai/evals/reports/<date>-<model>.json` and `.md` (use
`--out-dir` to change the folder). After every suite finishes, the scorecard is
rewritten and marked **partial** until the last selected suite is done, and the raw
per-suite reports are kept in a run directory next to it
(`<date>-<model>.run/`, with a `manifest.json`). If a run stops early, finish it with:

```bash
npm run eval:scorecard -- --model ollama:qwen3:8b --repeats 1 --spend-cap 0 \
  --resume apps/ai/evals/reports/<date>-<model>.run
```

`--resume` reuses suites marked complete only when the worktree is clean (both
when the run started and now), and the model digest, commit and run settings
(repeats, spend cap, selected suites, judge model, and for a local model
`BOB_OLLAMA_NUM_CTX` and `BOB_OLLAMA_MAX_TOKENS`) all match the recorded
manifest; otherwise it refuses and says what differs.

For a local model the scorecard uses the Ollama native `/api/chat` endpoint with
`think: false`, one request at a time (`BOB_EVAL_MAX_CONCURRENCY=1`), and keeps the
model loaded between calls. The judge model is the same model as the model under test.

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
status changes, with rule-scored and model-judged rows in separate tables. Add
`--out diff.md` to write the Markdown to a file.

## Check it works

- `npm run eval:scorecard -- --model ollama:qwen3:8b --dry-run --suites advice,planning`
  lists the selected suites, fixture and row counts, and the not-selected suites
  without calling a model.
- `npm run eval:scorecard -- --model ollama:qwen3:8b --suites advice,nope` is refused
  with the unknown suite name.
- `npm run eval:scorecard -- --compare a.json b.json` on two scorecards shows the
  changes.
- Unit tests cover fixture grouping (a duplicated-fixture interval matches the
  distinct fixture count), Wilson vs bootstrap intervals, suite selection, resume
  refusal, partial rendering, the Ollama adapter, the spend cap and the comparison:
  `apps/ai/tests/eval-scorecard.test.ts`.

## Recorded scorecard

One recorded local run is committed with the scorecard feature:
`apps/ai/evals/reports/2026-12-22-qwen3-8b.json` and `.md`. It was produced on
2026-12-22 on this repo's development machine (AMD Ryzen 7 8745HS, 16 logical
processors, 27.8 GiB RAM, Windows, Node v24.13.1, Ollama 0.40.17) from commit
`ca2a1b354c909a622809d4a68d640db3375c82ed` with:

```bash
npm run eval:scorecard -- --model ollama:qwen3:8b --repeats 1 --spend-cap 0 \
  --suites advice,continuity,planning,quality,voice-reply
```

The model is `qwen3:8b` (8.2B, Q4_K_M, digest `500a1f067a9f…`) and is also its
own judge, per the self-judging note above. The five selected suites cover 56
distinct fixtures (7 advice, 10 continuity, 10 planning, 10 quality, 19
voice-reply) at 1 repeat each, with no judge errors. Highlights, keeping
rule-scored and model-judged rows separate:

- Rule-scored: advice `answersDirectly` 100.0% (7 fixtures), quality
  `noMarkdown` 100.0% (10), voice-reply `endsAtSentence`, `lengthCap700`,
  `noIdentityLeak` and `noMarkdown` all 100.0% (15–19 fixtures where the
  scorer applied). The weakest rule-scored rows are planning
  `givesConcretePlan` at 33.3% (6 fixtures, 95% CI 8.3–66.7%, bootstrap),
  planning `noMarkdown` at 60.0% (10 fixtures, Wilson) and advice
  `noMarkdown` at 85.7% (7 fixtures, Wilson).
- Model-judged (same model judging itself): continuity fact use 50.0%
  (10 fixtures, 95% CI 23.7–76.3%, Wilson) and quality factual agreement
  90.0% (10 fixtures, 95% CI 59.6–98.2%, Wilson).

`helpfulness`, `memory` and `tools` were not selected for this run and are
listed as not run in the report. These numbers describe the fixed synthetic
fixtures on that machine only; see the limits below.

## Limits

- The numbers describe the fixed synthetic fixtures in `apps/ai/evals/data`, not
  real users or production traffic.
- Intervals describe uncertainty over the fixture set only. Repeats and duplicated
  executions are averaged per fixture first, so they improve the fixture mean but
  never count as extra fixtures. Fewer than 2 fixtures give no interval.
- The judge is the same model as the one under test, so model-judged rows are not
  independent evidence; they are reported separately and never merged with
  rule-scored rows.
- Standalone profiles (`documents`, `pictionary`, `picture-callers`) are not run by
  the scorecard; they need the AI Gateway and have their own output formats.
- A local model's result depends on its hardware, quantisation and Ollama version;
  other machines will differ. Local Ollama runs are slow on CPU.
- A comparison is descriptive over fixed fixtures; overlapping intervals are not a
  significance test.
