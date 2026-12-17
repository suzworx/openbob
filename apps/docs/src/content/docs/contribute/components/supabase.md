---
title: "Database (supabase/)"
description: "Migrations, local stack configuration, seed data, edge functions and email templates."
---

The `supabase/` folder holds everything the database and auth need. The same files drive the local stack
(`npx supabase start`, run for you by `dev:offline`) and a hosted project.

| Path | What it is |
| --- | --- |
| `migrations/` | The schema, one timestamped SQL file per change, applied in order |
| `config.toml` | Local stack and auth configuration; sign-up is off (invite-only) |
| `seed.sql` | Local seed data |
| `functions/` | Edge functions: `invite-account`, `notify-email`, `send-email`, `waitlist` |
| `templates/` | Auth email templates |

## Migrations

- Add a new file; never edit one that is already on `main`. `npm run check:migration-order` fails when a new
  migration sorts before an existing one, and `npm run lint:migrations` lints them.
- Removals use expand, then contract ([Data and security](/concepts/data-and-security/#changing-the-schema)).
- Every application table enables and forces row-level security.
- Never push unmerged migrations to a hosted database; preview with `supabase db push --dry-run`.

The generated [Database tables](/reference/database/) page lists every table and the migration that created
it.

## Edge functions

The API reference for the functions is served by the API at `/docs/edge`. Three of them are service
endpoints called by the API or by Supabase Auth with a secret or signed webhook; `waitlist` is public and
applies its own limits.
