const path = require("node:path");

exports.failureSummaryReporters = function failureSummaryReporters(root) {
  if (!process.env.GITHUB_STEP_SUMMARY || process.env.VITEST_WORKER_ID)
    return [];
  try {
    const file = path.join(root, "scripts/ci/guarded-failure-summary.cjs");
    return typeof require(file) === "function" ? [file] : [];
  } catch {
    return [];
  }
};
