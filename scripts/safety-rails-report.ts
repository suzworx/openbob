import { formatSafetyReport, runSafetyRailsReport } from '../apps/api/src/safety/report.ts';

const report = runSafetyRailsReport();
console.log(formatSafetyReport(report));
const missing = report.checks.filter((metric) => metric.positives === 0);
const missingHeldOut = report.heldOutChecks.filter((metric) => metric.positives === 0);
if (report.fixtureCount < 60 || report.heldOutFixtureCount < 20 || missing.length > 0 || missingHeldOut.length > 0) {
  console.error(`safety rails report: need at least 60 dev fixtures, at least 20 held-out fixtures and a positive fixture per check in each split; missing: ${[...missing, ...missingHeldOut].map((metric) => metric.check).join(', ') || 'fixtures'}`);
  process.exit(1);
}
