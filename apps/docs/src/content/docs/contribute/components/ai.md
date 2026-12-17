---
title: "Agent layer (apps/ai)"
description: "The agent loop, tool definitions, speech adapters, memory extractor and evals, imported by the server as @bob/ai."
---

`@bob/ai` is a library with no build step: it exports raw TypeScript, which `apps/api` imports through the
`@bob/ai` package name only (never by a relative path). It never imports `apps/api` or a database driver.

| | |
| --- | --- |
| Public API | `src/index.ts` (test helpers in `@bob/ai/testing`) |
| Agent | `src/agents.ts` (`createBobAgent`, `TURN_PROFILES`), instructions in `src/prompts.ts` |
| Provider and models | `src/config.ts` (AI Gateway, model defaults) |
| Tools | `src/tools.ts`, `productivity-tools.ts`, `memory-tools.ts`, `timer-tools.ts`, `voice-tools.ts`, `device-tools.ts`, `games/` |
| Memory | `src/memory-extractor.ts`, `src/embeddings.ts` |
| Evals | `evals/` ([Run the evals](/guides/evals/)) |
| Checks | `npm run typecheck --workspace @bob/ai`; live checks `npm run test:live` (needs a key) |

`apps/ai` has no unit suite of its own: the API's Vitest suite imports its modules directly.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `test:live` refuses to run | No `AI_GATEWAY_API_KEY` in the root `.env` | Add the key |
| Phantom type errors in a git worktree | The worktree resolves `@bob/ai` to the parent checkout | Run `npm install` inside the worktree |

Read next: [Agent and tools](/concepts/agent-and-tools/), [Choose models and voices](/guides/models-and-voices/).
