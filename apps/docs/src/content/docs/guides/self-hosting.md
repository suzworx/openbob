---
title: Self-host OpenBob
description: "Run the API, device socket and web app on your own host with a Supabase project."
---

One always-on host runs the API, the device WebSocket (`/v2/cardputer`) and the built web app. The
`Dockerfile` at the repository root builds that one image. Any container platform that can run it with a
health check on `/health` (port 7444) works. The full guide is `docs/deploy.md` in the repository. For
Google Cloud, the optional Terraform module in `infra/terraform/gcp` deploys the same image to Cloud Run;
see [Deploy to Google Cloud Run with Terraform](/guides/deploy-gcp/).

## What production needs

The image sets `BOB_PRODUCTION=1`. In production the server **refuses to start** unless these are set:

| Variable | What it is |
| --- | --- |
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_PUBLISHABLE_KEY` | The project's publishable key (public by design; it ships to browsers) |
| `BOB_DATABASE_URL` | The `bob_server` role through the Supabase session pooler |
| `AI_GATEWAY_API_KEY` | The model credential (needed for real replies) |

`DEVICE_SHARED_SECRET` is required only when `BOB_LEGACY_DEVICE_OWNER` is set. In production, `/api` is
always behind the bearer JWT guard, even on a loopback bind.

## Steps

1. **Create a Supabase project.** Put its ref under `[remotes.production]` in `supabase/config.toml` and run
   `npx supabase link --project-ref <ref>`.
2. **Apply the schema** with `npx supabase db push`. Then set the `bob_server` password and build the
   connection string.
3. **Deploy the edge functions** (`npx supabase functions deploy <name>`), set their secrets from
   `.env.supabase.example`, and push the auth config with `npx supabase config push --project-ref <ref>`.
4. **Build and run the image** with the variables from `.env.example` you need.
5. **Point your devices at the host.** Pair each device from the web app
   ([Devices and pairing](/hardware/pairing/)).

## Environment files

Each platform that needs secrets has a committed template with names and comments, never values:

| File | Applies to |
| --- | --- |
| `.env.example` | The API server (local `.env`, or your host's environment) |
| `.env.supabase.example` | Edge function secrets and the `env(...)` values in `config.toml` |
| `.env.github.example` | GitHub Actions secrets (only the firmware release signing key) |
| `apps/ui-v2/.env.example` | Optional build-time settings for the web app |

Copy a template to its git-ignored name (for example `.env.supabase`), fill it in, and load it with the
platform's own tool. `scripts/env-files.test.ts` keeps the templates in step with the code that reads them.

## Migrations: expand, then contract

`npx supabase db push` applies `supabase/migrations` to the linked project. It rejects a migration whose
version sorts at or before the newest one the project already has, so `npm run check:migration-order`
checks a branch for late files before merge. Never push unmerged migrations to a hosted database: preview
with `supabase db push --dry-run` and apply only what is on `main`.

Schema changes that remove something follow an expand-then-contract pattern: a migration first adds the new
shape and copies data, and a later "contract" migration drops the old shape once no running code reads it.

## Auth

Signups are disabled (`enable_signup = false`), so accounts are created only by invitation: a 6-digit
code, a magic link or a password, sent through the templates in `supabase/templates` and your SMTP
settings. Keep the dashboard toggle "Allow new users to sign up" **off**.

## Telemetry and spend

- Telemetry is chosen only by the standard `OTEL_*` variables. Without an OTLP endpoint, tracing is off.
  See [Observability](/guides/observability/).
- Never set `BOB_TRACE_PAYLOAD` or `BOB_DEBUG_PAYLOAD` on a deployment. With `BOB_PRODUCTION=1` the server
  refuses to boot when either is `1`.
- Set a spend cap on the AI Gateway, and a usage limit on your host.

## Rate limits

In-memory, per client IP, with these code defaults:

| Variable | Default | Effect |
| --- | --- | --- |
| `BOB_RATE_LIMIT_API_RPM` | `120` | `/api/*` requests per minute, then 429 |
| `BOB_RATE_LIMIT_DEVICE_RPM` | `20` | `/v2/cardputer` upgrades per minute, then 429 |
| `BOB_MAX_DEVICE_SESSIONS` | `3` | Concurrent device sessions in total, then 503 |

Behind a proxy, set `BOB_CLIENT_IP_HEADER` to the proxy's client-IP header. No header is trusted by default.

## Hosting the web app separately

The web app can also be hosted as a static site on its own, with the API elsewhere. See
`docs/deploy-web.md` in the repository. Set `BOB_CORS_ORIGINS` on the API only when a separately hosted
client needs cross-origin access to `/api/*`.
