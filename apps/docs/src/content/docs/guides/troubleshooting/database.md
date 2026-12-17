---
title: "Troubleshooting: database"
description: "Fixes for migrations, the local Supabase stack, the test databases and row-level security surprises."
---

## Migrations

| Symptom | Cause | Fix |
| --- | --- | --- |
| `/health` reports `schema_behind` | The database lacks migrations the code expects | Apply them; `dev:offline` does this for the local stack |
| `/health` reports `schema_ahead` | The database has migrations this code does not know | Run newer code, or check you are pointed at the right database |
| `npm run check:migration-order` fails | A new migration sorts before one already on `main` | Rename it with a later timestamp |
| `LegacyMigrationMissingLocalError` from Supabase | The branch lags `main` | Update the branch |

## Row-level security

A query that returns nothing it should is usually row-level security doing its job:

- Account work runs inside `withUser` (the request's JWT claims plus the `authenticated` role). A query
  outside it, as `bob_server`, sees no account rows.
- Shared rows are visible only to members of their space (`bob_private.is_space_member`).
- Tests connect as `bob_server` too, so they see exactly what production sees.

See [Data and security](/concepts/data-and-security/).

## The test databases

The API suites build a template database once (keyed by content) and give each test a copy. Templates are
not deleted automatically. To reset, stop every running suite first, then drop the harness's own databases:

```sh
docker exec supabase_db_Bob psql -U postgres -tAc \
  "select format('drop database if exists %I with (force);', datname) from pg_database
   where datname like 'bob\_tmpl\_%' or datname like 'bob\_test\_%'" \
  | docker exec -i supabase_db_Bob psql -U postgres
```

This touches only the harness's databases; the live `postgres` database is left alone. The next run
rebuilds its template in a few seconds.

| Symptom | Fix |
| --- | --- |
| `password authentication failed for user "bob_server"` | Make sure `data/offline.env` exists in the main checkout (created by `dev:offline`) and no worktree holds a different copy |

## Start over locally

```bash
npm run dev:offline -- --stop   # stop the local stack
npm run dev:offline             # start it again; migrations are reapplied as needed
```

Stopping keeps the Docker volume and its data. Deleting the volume erases all local data, including the dev
user; do that only on purpose.
