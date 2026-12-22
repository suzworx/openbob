---
name: migrations-and-rls
description: "Use when adding or changing Supabase SQL migrations, tables, functions, policies, grants or row-level security."
---

# Migrations and RLS

Migrations live in `supabase/migrations/` and are applied in filename order. `docs/deploy.md` explains expand-then-contract: a migration on main must be safe for the server already running. The database guide is `apps/docs/src/content/docs/concepts/data-and-security.md`.

## Rules

- Add a new migration file; never edit a merged one. Use a UTC timestamp later than the newest filename in `supabase/migrations/`, in the form `YYYYMMDDHHMMSS_<short_name>.sql`. `npm run check:migration-order` fails a file that sorts before the newest migration on the base branch.
- Additive only: add tables, columns, indexes, policies and functions. Dropping or renaming needs a contract migration marked with `-- bob:contract` and is a separate deploy step.
- New tables live in the `bob` schema, enable RLS and force RLS:
  `alter table bob.<name> enable row level security;` and `alter table bob.<name> force row level security;`.
- Account data uses policies keyed on `auth.uid()` and space membership helpers such as `bob_private.is_space_member`. Writes that only owners or admins may make check the existing helper `bob_private.is_space_owner_or_admin` in the policy.
- Revoke default grants from `public`, `anon` and `authenticated`, then grant only what a role needs. Security-definer functions live in `bob_private`, set `search_path = ''`, and revoke execute from `public`, `anon` and `authenticated` before granting `bob_server`.
- These tables are reached only through the server role behind `withUser`, which sets the account identity for RLS.
- `apps/api/src/web-health.ts` derives the expected schema version from the newest migration filename, so adding a migration needs no constant edit.
- Never run anything against a hosted database. Preview locally with the Docker stack; production applies only merged migrations.

## Tests and checks

- `npm run lint:migrations` and `npm run check:migration-order`
- `npm run test:db` (row-level-security and database suites)
- `npm run test:unit` (API suites, including account isolation)
- Add a database test that tries the forbidden cross-account and non-admin writes, not only the allowed path.
