import { formatSafetyReport, runSafetyRailsReport } from '../apps/api/src/safety/report.ts';

const report = runSafetyRailsReport();
console.log(formatSafetyReport(report));
const missing = report.checks.filter((metric) => metric.positives === 0);
if (report.fixtureCount < 60 || missing.length > 0) {
  console.error(`safety rails report: need at least 60 fixtures and a positive fixture per check; missing: ${missing.map((metric) => metric.check).join(', ') || 'fixtures'}`);
  process.exit(1);
}
