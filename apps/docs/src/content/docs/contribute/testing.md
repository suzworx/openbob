---
title: Testing
description: "The test suites, the real-Postgres test harness and the gates to pass before a pull request."
---

OpenBob tests against **real Postgres**: the same local Supabase stack that development uses. Start it
once with `npm run dev:offline` (see [Getting started](/start/quickstart/)) before the suites that
need a database.

## The suites

| Command | What it runs | Needs |
| --- | --- | --- |
| `npm run typecheck` | Strict TypeScript across the workspaces. Root `npm test` is an alias: it only typechecks | Nothing |
| `npm run test:unit` | The `@bob/api` Vitest suite (`npx vitest run --root apps/api` is the same) | Local Supabase stack |
| `npm run test:db` | Database-focused suite (`apps/api/vitest.db.config.ts`) | Local Supabase stack |
| `npm run test:scenarios` | Scenario suite (`apps/api/vitest.scenarios.config.ts`) | Local Supabase stack |
| `npm run test:scripts` | Tests for the repository scripts and tools | Nothing |
| `npm test --workspace @bob/ui-v2` | Web app unit tests (Vitest, jsdom, Testing Library) | Nothing |
| `npm run test:e2e` | Playwright end-to-end tests of the web app, with a scripted AI stub | Local Supabase stack |
| `npm run test:e2e:smoke` | Only the `@smoke` e2e specs (sign-in, chat reply, calendar), about a minute | Local Supabase stack |
| `npm run test:firmware` | Firmware host unit tests (plain C++ on your machine) | A C++ toolchain |
| `npm run test:live` | Live AI checks against real models | `AI_GATEWAY_API_KEY` |
| `npm run eval` | Agent eval suites in `apps/ai/evals` against real models | `AI_GATEWAY_API_KEY` |

Run a single API test file with:

```bash
npx vitest run --root apps/api tests/<file>.test.ts
```

:::tip[Paid runs]
`test:live`, `test:e2e:live` and the evals call real models through the AI Gateway, so each turn costs
money. The default e2e run uses a free, deterministic scripted stub.
:::

## How the test database works

The harness lives in `apps/api/tests/support/`:

- `createTestDb()` gives **each test file its own database**, connected as the production role
  `bob_server`, so row-level security is enforced in tests exactly as in production.
- Every per-test database is cloned from a migration-complete **template**
  (`CREATE DATABASE ... TEMPLATE`). The template name hashes the build recipe and the name and content of
  every file in `supabase/migrations/`, so a branch that changes a migration gets its own template.
- The harness never writes to the live schema. Many suites can run at once on one machine: template builds
  are serialised with a Postgres advisory lock, and per-test databases are named by process and dropped on
  teardown.

Tests must not depend on timing: await the promise you started instead of polling with a short timeout. A
real-Postgres turn can take longer than a second under a full parallel run.

The full write-up, including how to reset the harness's databases, is `docs/testing.md` in the repository.

## The gates

| Command | What it checks |
| --- | --- |
| `npm run check` | Fast gate: import boundaries, code quality, UI catalogue, iOS design, typecheck and the API unit tests |
| `npm run validate` | The full pre-PR gate: whitespace, ignored-file and secret scans of the staged diff, typecheck, all suites, the dead-code check, the doc-path check and the firmware build. Add `-- --skip-firmware` to skip PlatformIO |

Run `npm run validate` before you open a pull request. See [Contributing](/contribute/overview/) for the checks
each gate runs.

## Device tests

| Command | What it does |
| --- | --- |
| `npm run device:compile` | Proves the firmware links (a build, not a unit suite) |
| `npm run test:firmware` | Host unit tests for the portable C++ |
| `npm run device:test` | On-device harness: flashes the board and scores real turns |
| `npm run device:hil` | Hardware-in-the-loop scenarios (`scripts/hil/run.mjs`); `device:hil:dry` for a dry run |
