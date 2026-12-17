---
title: Write the docs
description: "How this documentation site is organised, how to preview it, and how the reference pages are generated from the code."
---

This site is an [Astro Starlight](https://starlight.astro.build) project in `apps/docs`. It builds to static
files, with search ([Pagefind](https://pagefind.app)), diagrams ([Mermaid](https://mermaid.js.org)) and an
`llms.txt` for AI tools.

## Preview

```bash
cd apps/docs
npm install
npm run dev        # http://localhost:4321, reloads on save
npm run build      # regenerate the reference pages, then build to dist/
npm run preview    # serve dist/
```

`apps/docs` is a standalone package with its own lockfile, outside the root npm workspaces, so the docs
toolchain never touches the app's dependencies.

## Where a page goes

The sections follow [Diátaxis](https://diataxis.fr): each page has one job.

| Section | Type | Write it when |
| --- | --- | --- |
| Start | Tutorial | A newcomer needs a guided first success |
| Guides | How-to | Someone has a goal and needs the steps |
| Hardware | How-to and reference | It is about a physical device |
| Concepts | Explanation | Someone needs to understand how and why |
| Reference | Reference | Someone needs to look up a fact |
| Contribute | How-to | Someone wants to change OpenBob |

Pages are Markdown (or MDX for Starlight components such as `Steps`, `Tabs`, `Cards` and `FileTree`) in
`apps/docs/src/content/docs/`. Add a new page to the sidebar in `apps/docs/astro.config.mjs`.

## Generated reference pages

Four reference pages are generated from the code by `apps/docs/scripts/gen-reference.mjs` and must not be
edited by hand:

| Page | Source |
| --- | --- |
| [Configuration](/reference/configuration/) | `.env.example`, `apps/ui-v2/.env.example` |
| [Device protocol](/reference/voice-protocol/) | `apps/api/src/voice/protocol*.ts` and the wire fixtures |
| [Database tables](/reference/database/) | `supabase/migrations/` |
| [Agent tools](/reference/agent-tools/) | `apps/api/src/tools/catalog.ts` |

Regenerate after changing a source:

```bash
npm run docs:gen                      # from the repository root
npm run gen:check --prefix apps/docs  # exits 1 when a page is stale
```

`npm run build` in `apps/docs` always regenerates first, so a deployed site never lags the code.

## Rules

- Every statement must be true of the code. Link to the file that proves it when that helps.
- Never put a real secret, key, token, personal detail or private hostname on a page; use placeholders such
  as `<your-key>` and `<your-host>`. Secret values in `.env.example` are hidden by the generator.
- Planned features are marked as planned, not described as if they exist.
- Use relative links (`/concepts/architecture/`) so they work in previews.

## Deploy

The site is published to GitHub Pages by `.github/workflows/docs-pages.yml` on pushes to `main` that touch
`apps/docs/**`. `apps/docs/public/CNAME` sets the custom domain. The output in `dist/` is plain static files,
so any static host works.
