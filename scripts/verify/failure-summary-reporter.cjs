const path = require("node:path");

function guardedReporter(root) {
  try {
    const file = path.join(root, "scripts/ci/guarded-failure-summary.cjs");

    // oxlint-disable-next-line node/global-require -- the guarded reporter loads on demand from a computed path inside try, so a missing or broken file yields no reporter and never fails the config (AL-2728)
    return typeof require(file) === "function" ? [file] : [];
  } catch {
    return [];
  }
}

module.exports.failureSummaryReporters = function failureSummaryReporters(
  root,
) {
  if (!process.env.GITHUB_STEP_SUMMARY || process.env.VITEST_WORKER_ID) {
    return [];
  }

  return guardedReporter(root);
};

module.exports.playwrightSummaryReporters = function playwrightSummaryReporters(
  root,
) {
  const { CI, GITHUB_STEP_SUMMARY, VITEST_WORKER_ID } = process.env;

  if (!(GITHUB_STEP_SUMMARY || CI) || VITEST_WORKER_ID) {
    return [];
  }

  return guardedReporter(root);
};
