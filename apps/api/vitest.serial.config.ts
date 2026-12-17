import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import rootConfig from '../../vitest.config.ts';

// The serial half of the api unit run (`npm test --workspace @bob/api`).
// These suites build whole databases or hold long Postgres transactions, so
// beside the parallel half's per-test template clones they lost the race for
// the one local Postgres: every local `npm run validate` timed out in them
// (hooks at 60 s), yet each passed alone. The parallel run excludes them
// (apps/api/package.json `test`) and this run takes them one file at a time
// after it, with the same timeouts as everything else.
const SERIAL_SUITES = [
  'tests/pg-template.test.ts',
  'tests/platform/health-schema-version.test.ts',
  'tests/platform/jobs/routine-queue-postgres.test.ts',
  // Its teardown counts live connections, so the parallel half's clones skew it (validate run 5).
  'tests/support/test-db.test.ts',
];

export default mergeConfig(rootConfig, defineConfig({
  test: {
    root: dirname(fileURLToPath(import.meta.url)),
    include: SERIAL_SUITES,
    fileParallelism: false,
  },
}));
