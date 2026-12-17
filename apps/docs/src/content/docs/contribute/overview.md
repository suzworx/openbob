---
title: How to contribute
description: "The workflow for changing OpenBob: set up, the rules every change follows, the gates to pass and how to open a pull request."
---

Issues and pull requests are welcome. This page is the short version; the repository's `AGENTS.md` is the
detailed reference that every change follows.

## The workflow

1. **Set up.** `npm run setup` checks Node, creates `.env` from the example and installs. Then
   `npm run dev:offline -- --stub-ai` gives you the whole stack ([Quickstart](/start/quickstart/)).
2. **Find your way.** [Repository tour](/contribute/repo-tour/) and the [component pages](/contribute/components/api/).
3. **Write the test first.** Pick the right layer from [Testing](/contribute/testing/).
4. **Run the gates.** `npm run check` while you work; `npm run validate` before you open a pull request.
5. **Open a pull request** against `main`, with a conventional-commit title and the verification you did.

## Rules every change follows

- **Zod at every wire boundary.** HTTP bodies, device messages and tool inputs are validated by schemas.
- **Privacy.** No audio, transcripts, agent text, credentials, URLs or prompts in logs, traces or metrics.
- **Secrets stay out of git.** Never commit a filled env file, and never pass a secret on the command line.
  `npm run validate` scans the staged diff for credential-shaped content.
- **Module boundaries.** `npm run check:boundaries` enforces the layering (for example, only `voice/` imports
  the device wire contract, `apps/ai` never imports `apps/api` or a database driver, and the web app imports
  only `web-schemas.ts` from the API). It has no exception list.
- **Device code** never imports secrets, database modules or provider SDKs.
- **Database changes** are new migration files; removals use expand-then-contract
  ([Data and security](/concepts/data-and-security/#changing-the-schema)).
- **UI** in `apps/ui-v2` uses the Astryx design-system components only (`apps/ui-v2/CLAUDE.md`).

## Style

TypeScript, 2-space indent, semicolons, explicit return types, kebab-case file names, and `.ts` extensions in
relative imports. Small, atomic commits.

## Quality gates

| Gate | What fails it |
| --- | --- |
| `npm run check:quality` (Biome) | `any`, `==`, untyped `let`, assignment in a condition, a useless `catch`, a switch fall-through, an unused import. Ratchets: cognitive complexity over 15, files over 1,000 lines, non-null assertions, import cycles |
| `npm run lint:dead` (knip) | An unused file, export or dependency, or an undeclared one |
| `npm run check:boundaries` | A layering violation |
| `npm run check:docs` | A backticked path in `AGENTS.md`, `CLAUDE.md`, `README.md` or `docs/log-reference.md` that does not exist |
| `npm run typecheck` | Strict TypeScript |

## Commits and pull requests

Commit messages and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/)
(`feat:`, `fix:`, `docs:`, `test:`, `chore:`), because versions are derived from them
([Releases](/contribute/releases/)). A pull request says how it was verified.

## Security

Report vulnerabilities privately, as described in the repository's
[SECURITY.md](https://github.com/suzworx/openbob/blob/main/SECURITY.md). Do not open a public issue.
