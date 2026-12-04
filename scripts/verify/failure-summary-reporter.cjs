const path = require("node:path");

function guardedReporter(root) {
  try {
    const file = path.join(root, "scripts/ci/guarded-failure-summary.cjs");
    return typeof require(file) === "function" ? [file] : [];
  } catch {
    return [];
  }
}

exports.failureSummaryReporters = function failureSummaryReporters(root) {
  if (!process.env.GITHUB_STEP_SUMMARY || process.env.VITEST_WORKER_ID)
    return [];
  return guardedReporter(root);
};

exports.playwrightSummaryReporters = function playwrightSummaryReporters(root) {
  const { CI, GITHUB_STEP_SUMMARY, VITEST_WORKER_ID } = process.env;
  if (!(GITHUB_STEP_SUMMARY || CI) || VITEST_WORKER_ID) return [];
  return guardedReporter(root);
};
