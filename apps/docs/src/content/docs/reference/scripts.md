---
title: npm scripts
description: "The root npm scripts for running, testing, checking and working with devices, from package.json."
---

Run these from the repository root. Workspace-level scripts are on each [component page](/contribute/repo-tour/).

## Run

| Script | What it does |
| --- | --- |
| `npm run setup` | Checks Node, creates `.env` from the example when missing, installs, then checks `.env` keys |
| `npm run dev:offline` | Local Supabase in Docker plus the dev servers. Flags: `--stub-ai`, `--status`, `--stop`, `--code`, `--regen-password` |
| `npm run dev` | `dev:all`: the API (tsx watch) and the web app together |
| `npm run dev:api` | Only the API server (port 7444) |
| `npm run dev:ui` | Only the web app (Vite, port 5173, proxies `/api` to 7444) |
| `npm run dev:debug` | The API with debug channels on (the debug log holds transcripts; never share it) |
| `npm run start` | The API once, without watch |
| `npm run debug` | The API with the Node inspector |
| `npm run mdns` | Announce the dev server on the LAN by mDNS (`BOB_MDNS_IP` to pick the address) |
| `npm run seed:demo` | Seed demo data |

## Test

| Script | What it does |
| --- | --- |
| `npm run typecheck` | Strict TypeScript across workspaces (`npm test` is the same) |
| `npm run test:unit` | The API Vitest suite (needs the local stack) |
| `npm run test:db`, `npm run test:scenarios` | Database and scenario suites |
| `npm run test:scripts` | Tests of `scripts/` and `tools/` |
| `npm run test:e2e`, `test:e2e:smoke`, `test:e2e:live` | Playwright suites of the web app (live = real models, paid) |
| `npm run test:live` | Live AI checks (needs `AI_GATEWAY_API_KEY`) |
| `npm run eval`, `eval:memory`, `eval:tools`, `eval:advice`, `eval:helpfulness` | Agent eval suites against real models |
| `npm run eval:scorecard` | Run every eval-runner suite on one model and write a dated scorecard; `--compare` diffs two scorecards, `--dry-run` prints the plan |
| `npm run test:firmware` | Firmware host unit tests |

## Check

| Script | What it does |
| --- | --- |
| `npm run check` | Fast gate: boundaries, quality, UI catalogue, iOS design, typecheck, API unit tests |
| `npm run validate` | Full pre-PR gate (`-- --skip-firmware` to skip the PlatformIO build) |
| `npm run check:boundaries` | Import-layering rules (`scripts/check-boundaries.mjs`) |
| `npm run check:quality` | Biome rules and the complexity/size ratchets |
| `npm run lint:dead` | Dead code and undeclared dependencies (knip) |
| `npm run check:docs` | Backticked paths in `AGENTS.md`, `CLAUDE.md`, `README.md` and `docs/log-reference.md` exist |
| `npm run check:migration-order` | No migration sorts before one already on `main` |
| `npm run lint:migrations` | Migration lint |
| `npm run docs:gen` | Regenerate the generated pages of this site |

## Devices

| Script | What it does |
| --- | --- |
| `npm run device:compile` | Build the Cardputer developer firmware |
| `npm run device:flash` | Build and flash (`BOB_COM_PORT`, default `COM3`) |
| `npm run device:monitor` | Serial monitor, copied to `data/device.log` |
| `npm run device:run` | Flash, then monitor |
| `npm run monitor` | Device serial and server journal in one terminal (`DEV ` / `API ` prefixes) |
| `npm run api:monitor` | Tail the server journal |
| `npm run device:test` | On-device test harness |
| `npm run device:hil`, `device:hil:dry` | Hardware-in-the-loop scenarios |
| `npm run firmware:budget` | Check the firmware's flash and RAM budget |
| `npm run turn:timeline` | Print one turn's timeline from the logs |

## Housekeeping

| Script | What it does |
| --- | --- |
| `npm run clean`, `npm run cleanup` | Clean build output and leftovers |
| `npm run logs:clean` | Clean the log files |
| `npm run release:check` | Pre-release checks |
| `npm run attest` | Publish a local validate pass as a commit status, so CI can skip a repeat run |
