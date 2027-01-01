async function bestEffort(operation) {
  await Promise.try(operation).catch(() => undefined);
}

module.exports = class OptionalFailureSummary {
  onInit(...args) {
    return bestEffort(() => {
      // oxlint-disable-next-line node/global-require -- each runner loads only its own reporter when its first hook fires, inside bestEffort, so a load failure never breaks the run (AL-2728)
      const Reporter = require("./vitest-failure-summary.mjs").default;
      this.reporter = new Reporter();

      return this.reporter.onInit(...args);
    });
  }

  onTestRunEnd(...args) {
    return bestEffort(() => this.reporter?.onTestRunEnd(...args));
  }

  onBegin(config, suite) {
    this.hasEmptyShare = Boolean(config.shard) && !suite.allTests().length;

    return bestEffort(() => {
      // oxlint-disable-next-line node/global-require -- each runner loads only its own reporter when its first hook fires, inside bestEffort, so a load failure never breaks the run (AL-2728)
      const Reporter = require("./playwright-failure-summary.mjs").default;
      this.reporter = new Reporter();

      return this.reporter.onBegin(config, suite);
    });
  }

  async onEnd(result) {
    const status = this.hasEmptyShare ? "failed" : result.status;
    await bestEffort(() => this.reporter?.onEnd({ ...result, status }));

    return { status };
  }
};
