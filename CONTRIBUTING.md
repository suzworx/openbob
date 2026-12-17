# Contributing to OpenBob

Thanks for helping. This page covers setting up, the checks a change must pass
and what a good pull request looks like. `AGENTS.md` is the technical
reference behind it: architecture, module boundaries, the device wire contract
and style.

## Ground rules

- **Bob lightens up people's moods.** Every feature, reply and animation is
  judged first by whether it leaves people feeling better. Errors are shown
  kindly.
- **Privacy first.** Logs, telemetry, tests and issues never contain audio,
  transcripts, agent text, prompts, credentials or personal data.
- **Boundaries are enforced.** Every wire boundary is validated with Zod, and a
  client transport or device never couples to the agent implementation
  (`docs/architecture.md`).
- **Tests first.** New behaviour and bug fixes come with a test that fails
  without the change.

## Set up

You need Node 22 or newer and Docker (for the local Supabase stack).

```bash
npm install
cp .env.example .env
npm run dev:offline -- --stub-ai
```

This starts the local Supabase stack, applies the migrations, creates a dev
user and runs the server (port 7444) and the web app (`http://localhost:5173`).
`--stub-ai` replaces every model call with a stub, so no API key is needed. See
`README.md` for the device firmware and the iPhone app, and `docs/mac-setup.md`
for macOS specifics.

## Before you open a pull request

Run the gate:

```bash
npm run validate -- --skip-firmware   # add the firmware compile by dropping the flag
```

It runs the secret scan, the import-boundary and dead-code checks, the code
quality ratchets, the strict typecheck and the unit suites. The API suite needs
the local Supabase stack (`npm run dev:offline` or `npx supabase start`).

Depending on what you changed, also run:

| Changed | Run |
| --- | --- |
| `apps/ui-v2` | `npm run test:e2e` (Playwright), and look at the rendered page in light and dark |
| `apps/cardputer` firmware | `npm run test:firmware`, `npm run device:compile`, and a hardware-in-the-loop run if you have a Cardputer (`docs/cardputer/hil.md`) |
| `supabase/migrations` | `npm run lint:migrations` and `npm run test:db` |
| `apps/ai` prompts or tools | `npm run eval` (needs `AI_GATEWAY_API_KEY`) |
| journal events | the table in `docs/log-reference.md` |

## Pull requests

- Keep a pull request to one objective, made of small commits.
- Titles and commit messages follow
  [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`,
  `fix:`, `docs:`, `test:`, `chore:`); a check enforces the PR title.
- Fill in the pull request template: what changed, and the evidence that it
  works (test output, screenshots, device logs).
- UI work in `apps/ui-v2` follows the Astryx rules in `apps/ui-v2/AGENTS.md`.
- Never commit `.env` files, `apps/cardputer/include/secrets.h`, keys, audio
  or personal data.

## Reporting bugs and security issues

Open an issue with the bug template for a reproducible problem. Report security
vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
