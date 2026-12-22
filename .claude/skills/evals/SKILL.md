---
name: evals
description: "Use when changing agent instructions, prompts, tools, model choice or anything measured by the eval suites under apps/ai/evals."
---

# Evals

Unit tests prove the code; evals measure model behaviour. Suites live in `apps/ai/evals/`, with synthetic fixtures under `apps/ai/evals/data/` and the runner in `apps/ai/evals/eval-runner.ts`. Scorers are in `apps/ai/src/eval-scorers.ts`. The user guide is `apps/docs/src/content/docs/guides/evals.md` and the recorded baseline is in `docs/observability.md`.

## Rules

- Fixtures are synthetic. Never put a real conversation, memory, name, email address or other personal data in `apps/ai/evals/data/` or in a test.
- Evals call real models through the AI Gateway and need `AI_GATEWAY_API_KEY`; they cost money and are on-demand only, never part of `npm run validate`. Run the suite for the area you changed, for example `npm run eval:tools` or `npm run eval:memory`.
- Unit tests never fake an agent's `stream` or `generate`; use the real-SDK harness in `apps/api/tests/support/agent-harness.ts`. The script gate in `scripts/no-agent-doubles.test.mjs` fails a new hand-written double.
- When you report a score or latency, give the command, date, machine and sample size, and say what was not measured.
- A prompt change keeps instructions byte-stable per turn so prompt caching still works.

## Tests and checks

- `npm run eval`, `npm run eval:tools`, `npm run eval:memory`, `npm run eval:advice`, `npm run eval:helpfulness`
- `npm run test:scripts` for the script and gate tests
- `npm test --workspace @bob/ai`
- `npm run check:quality` and `npm run lint:dead`
