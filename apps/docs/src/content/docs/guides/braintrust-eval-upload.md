---
title: Upload evals to Braintrust
description: "Opt-in upload of synthetic eval runs to a Braintrust project through the official SDK; local runs stay local."
---

By default `npm run eval` runs every suite in-process and uploads nothing. Set
`BOB_EVAL_BACKEND=braintrust` with `BRAINTRUST_API_KEY` to send each suite
through the official `braintrust` SDK as an experiment in the `openbob`
project. The runner sends each row's input, output, expected value, metadata
and every score that applies. Null scores (a scorer that does not apply to that
fixture) are dropped, never uploaded as 0.

## Turn it on

Put both values in the environment or the repo-root `.env` (git-ignored; never
commit the key or pass it on a command line):

```bash
BOB_EVAL_BACKEND=braintrust
BRAINTRUST_API_KEY=...
```

Then run a suite as usual, for example:

```bash
npm run eval:memory
```

The experiment is named after the suite (`memory`, `tools`, `voice-reply`, ...).
Unset `BOB_EVAL_BACKEND` or set it to `local` to return to the default. An
unknown `BOB_EVAL_BACKEND` value fails loudly, and `braintrust` without
`BRAINTRUST_API_KEY` fails before any task runs instead of falling back to
local.

## How to check it works

`npm run eval:memory` prints `experiment memory (Braintrust, uploaded): ...`
and the experiment appears in the `openbob` project. The unit suite
`apps/ai/tests/eval-runner.test.ts` runs a small synthetic suite against a
local fake of the Braintrust HTTP API and asserts the login, experiment
registration, rows and their scores; it also asserts that local mode makes no
network call and that the production-key guard still runs first. A live
upload is not part of CI and has not been verified with a real key here.

## Limits

- Uploading sends fixture text and replies to a third party. Only the synthetic
  fixtures under `apps/ai/evals/data/` may be uploaded; never use real
  conversations, memories or user data.
- The `braintrust` package is a devDependency for evals only. The server
  runtime and the Docker image use `npm ci --omit=dev`, do not install it, and
  no server source imports it.
- The standalone profiles (`apps/ai/evals/documents.eval.ts`,
  `apps/ai/evals/pictionary.eval.ts` and `apps/ai/evals/picture-callers.eval.ts`)
  do not go through `apps/ai/evals/eval-runner.ts` and do not upload.
- The production-key guard (`BOB_PROD_KEY_FINGERPRINT`) still applies before
  any eval runs or uploads.
- Git metadata is capped to the commit hash, branch and dirty flag (plus the
  backend's ancestor commit hashes); author name, author email and commit
  message are never sent, even when the organisation allows all git metadata.
