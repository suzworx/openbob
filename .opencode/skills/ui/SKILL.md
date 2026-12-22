---
name: ui
description: "Use when building or changing anything in the web app apps/ui-v2."
---

# Web UI (apps/ui-v2)

Read `apps/ui-v2/AGENTS.md` before writing any UI. It is the full rule set for the web app; this skill is the short reminder.

## Rules

- Astryx is the only source of UI. Never hand-write markup, spacing or styling, and never add a CSS file beyond `apps/ui-v2/src/base.css`.
- Work through the Astryx CLI from `apps/ui-v2/` before writing components: `npx astryx build "<what the screen is for>"`, then `npx astryx template <name> [--skeleton]`, then `npx astryx component <Name> --dense` for every component you use. Add `--dense` to any command for compact output.
- Never run `astryx swizzle`; it writes component copies into the repository.
- No raw `div` or `span` layout, no `style={{}}`, no `className`, no hardcoded hex or pixel values. Use the theme tokens and the existing components.
- Feature code lives in one folder per feature under `apps/ui-v2/src/features/`, with its `*-api.ts` client, hooks, components and tests together. Shared hooks are in `apps/ui-v2/src/lib/`.
- Reuse the one composer and conversation view; make an existing component configuration-driven instead of creating a near-duplicate.
- Check the rendered result in light and dark at both a phone and a desktop width before calling a UI change done.

## Tests and checks

- `npm test --workspace @bob/ui-v2` (Vitest with jsdom and Testing Library)
- `npm run test:e2e` (Playwright, needs the local database stack)
- `npm run check:ui-catalog`
- `npm run check:ios-design` when a screen shared with the iOS shell changes
- `npm run typecheck`, `npm run check:quality`, `npm run lint:dead`
