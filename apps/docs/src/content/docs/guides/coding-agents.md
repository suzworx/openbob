---
title: Coding agents
description: "How OpenBob changes go from issue to plan, worktree, build, independent review, gates and pull request with Claude Code and OpenCode."
---

OpenBob ships its coding workflow in the repository so Claude Code and OpenCode use the same roles,
rules and checks. The workflow is a set of sub-agent definitions, four domain skills and this guide.

## What is in the repository

The single source of truth is `agents/`:

- `agents/roles/` defines four roles: **planner** (turns an issue into a test-first plan, read-only),
  **builder** (implements the plan in a worktree), **reviewer** (independent read-only review) and
  **verifier** (runs the gates and reports evidence; it has no file-edit tools).
- `agents/skills/` holds four domain skills: `device-wire-contract`, `migrations-and-rls`, `evals` and `ui`.

`npm run agents:sync` generates the tool-specific files from that source:
`.claude/agents/` and `.claude/skills/` for Claude Code, and `.opencode/agents/` and
`.opencode/skills/` for OpenCode. Never edit the generated files by hand.

## How a change goes through the workflow

1. **Issue to plan.** Run the planner (Claude Code: `/agents`, or ask Claude to use the `planner`
   subagent; OpenCode: `@planner`, or ask it to start the `planner` agent). Read `AGENTS.md` and
   `CONTRIBUTING.md` first. The plan names the files, the failing tests to write first, the steps,
   risks and the commands to verify.
2. **Worktree.** Start from `origin/main` in a separate checkout:
   `git worktree add -b <branch> <dir> origin/main`. Never edit the main checkout or switch its branch.
3. **Build.** The builder implements the plan in that worktree, test first, loading the matching skill
   (`device-wire-contract`, `migrations-and-rls`, `evals` or `ui`). It keeps new features off by
   default, uses Zod at wire boundaries, never logs prompts, transcripts, tool arguments, tool results,
   secrets or personal data, and commits in small Conventional Commits.
4. **Independent review.** The reviewer gets the plan, the full diff from
   `git diff origin/main...HEAD` and the list of checks that ran. The reviewer is read-only: it cannot
   edit files or run commands, so it cannot quietly fix what it finds; findings come back to the
   builder with file and line.
5. **Gates.** The verifier runs the checks that match the touched areas and reports the exact commands
   and output: `npm run typecheck`, `npm run check:boundaries`, `npm run check:quality`, `npm run lint:dead`,
   `npm run check:docs`, `npm run check:agents`, the affected workspaces with
   `npm test --workspace @bob/ai` or `npm test --workspace @bob/ui-v2`, `npm run test:scripts`, and
   with the local database stack running `npm run test:unit`, `npm run test:db` and `npm run test:e2e`.
   Before reporting ready, run `npm run validate -- --skip-firmware` (drop the flag when firmware
   changed).
6. **Pull request.** Push only the branch you own and open a pull request against `main` with the
   template's evidence: what changed, what ran, what passed, what could not run locally and why. The
   reviewer's findings and the verifier's results go in the pull request. Never merge your own pull
   request, and never weaken or skip a test or gate to get green.

## How to turn it on

Nothing else to install. Claude Code loads project agents and skills from `.claude/agents/` and
`.claude/skills/`; OpenCode loads them from `.opencode/agents/` and `.opencode/skills/`. To change a
role or a skill, edit the file under `agents/`, run `npm run agents:sync`, and commit the source and
both generated copies together.

## How to check it

```bash
npm run check:agents
```

It fails when a required role or skill is missing, when either tool's copy is missing or out of date,
when frontmatter is invalid, when a read-only role can edit or use a shell, when an agent file or the
guide refers to an `npm` script or repository path that does not exist, or when a private path or
email address appears. `npm run validate` runs the same check.

## Limits

- Agent definitions are instructions plus tool permissions; they are not a sandbox. Enforcement
  depends on the Claude Code or OpenCode version you run, and a human still reviews and merges.
- The roles cover `apps/api`, `apps/ai`, `apps/ui-v2`, `apps/cardputer` and `supabase/migrations`.
  Platform-specific hardware-in-the-loop runs and live evals still need their own hardware and keys.
- No private settings, sessions, names or local paths are part of these files. Keep personal
  configuration out of the repository.
