# OpenBob docs site

The documentation site for OpenBob, published at <https://openbob.fun>. Built with
[Astro Starlight](https://starlight.astro.build): Pagefind search, Mermaid diagrams, light and dark themes,
"Edit this page" links and an `llms.txt`.

This folder is a standalone npm package with its own lockfile. It is excluded from the root workspaces
(`"!apps/docs"` in the root `package.json`), so its toolchain never touches the app's dependencies.

## Build and preview

```bash
cd apps/docs
npm ci             # or npm install
npm run dev        # http://localhost:4321, live reload
npm run build      # regenerate the reference pages, then build to dist/
npm run preview    # serve dist/ locally
```

## Generated pages

`scripts/gen-reference.mjs` (Node built-ins only) writes four pages in `src/content/docs/reference/` from the
repository sources: `configuration.md` (the `.env.example` files, secret values hidden), `voice-protocol.md`
(the Zod schemas in `apps/api/src/voice/protocol*.ts` and the wire fixtures), `database.md` (the migrations)
and `agent-tools.md` (the tool catalogue). Do not edit them by hand.

```bash
npm run gen          # here, or `npm run docs:gen` from the repository root
npm run gen:check    # exits 1 when a generated page is stale
```

`npm run build` always regenerates first.

## Writing

Pages live in `src/content/docs/` (Markdown, or MDX for Starlight components). The sidebar is in
`astro.config.mjs`. Structure and rules: the site's "Write the docs" page
(`src/content/docs/contribute/docs.md`).

## Deploy

`npm run build` produces plain static files in `dist/`, so any static host can serve them.

The repository deploys to GitHub Pages with `.github/workflows/docs-pages.yml` (push to `main` touching
`apps/docs/**`, or a manual run). `public/CNAME` holds the custom domain `openbob.fun` and is copied into
`dist/`. One-time setup by a repository admin:

1. **Settings → Pages:** set the source to **GitHub Actions**, the custom domain to `openbob.fun`, and turn
   on **Enforce HTTPS** once the certificate is issued.
2. **DNS** at the domain's DNS host: apex `A` records `185.199.108.153`, `185.199.109.153`,
   `185.199.110.153`, `185.199.111.153`; `AAAA` records `2606:50c0:8000::153`, `2606:50c0:8001::153`,
   `2606:50c0:8002::153`, `2606:50c0:8003::153`; and a `www` `CNAME` to `suzworx.github.io`.
