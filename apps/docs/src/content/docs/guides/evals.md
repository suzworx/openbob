---
title: Run the evals
description: "Measure the agent against real models with the eval suites: what each suite scores, how to run it, and the recorded baseline."
---

Unit tests prove the code; evals measure the model's behaviour. The suites live in `apps/ai/evals/`, with
synthetic fixtures in `apps/ai/evals/data/` (never real conversations).

:::caution[Costs money]
Evals call real models through the AI Gateway and need `AI_GATEWAY_API_KEY`. A suite refuses to run
without it rather than score stub output. They are on-demand only, not part of `npm run validate`.
:::

## Run

```bash
npm run eval              # the six core suites; prints per-scorer means
npm run eval:tools        # one area
npm run eval:memory
npm run eval:advice
npm run eval:helpfulness
```

Nothing is uploaded by default. Set `BOB_EVAL_BACKEND=braintrust` with `BRAINTRUST_API_KEY` to upload
each suite as an experiment; see [Upload evals to Braintrust](/guides/braintrust-eval-upload/).
For a dated scorecard of every eval-runner suite on one model (with confidence intervals and a
comparison mode), see [Eval scorecard](/guides/eval-scorecard/).
The judge model is `BOB_EVAL_JUDGE_MODEL`, which follows `BOB_CHAT_MODEL` when empty.

## What the main suites score

| Suite | Scorers | What it measures |
| --- | --- | --- |
| `voice-reply` | `lengthCap700`, `endsAtSentence`, `noMarkdown`, `isEnglish` | The reply rules the device depends on: at most 700 characters, ends at a sentence, no markdown, English |
| `tools` | `toolNameMatch` | Whether the agent called the tool the fixture expects |
| `continuity` | judge | Using a fact introduced two turns earlier |
| `quality` | judge + `noMarkdown` | Answer quality against a reference, on speakable replies |

Further suites in the folder: `advice`, `documents`, `helpfulness`, `memory` and `planning`.

## Baseline

The repository records a baseline (`docs/observability.md`). The re-run with recreated fixtures on
2026-09-14 scored:

| Suite | Score |
| --- | --- |
| continuity | 75% |
| quality | 98% (judge) / 100% (noMarkdown) |
| tools | 90% |
| voice-reply | 100% on all four scorers |

## When to run them

- Before changing `BOB_CHAT_MODEL` or another model.
- After changing the agent instructions in `apps/ai/src/prompts.ts`, or a tool's description.
- Compare against the baseline before shipping.
