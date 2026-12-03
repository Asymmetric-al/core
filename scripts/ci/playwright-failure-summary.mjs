import path from "node:path";

import { appendTestFailures, shellArgument } from "./test-failure-summary.mjs";

export default class PlaywrightFailureSummary {
  onBegin(config, suite) {
    this.config = config;
    this.suite = suite;
  }

  onEnd(result) {
    if (result.status === "passed" || !this.suite) return;
    const config = path.relative(process.cwd(), this.config.configFile);
    const rerun =
      config === "playwright.auth-mail.config.ts"
        ? "bun run test:e2e:auth-mail"
        : "bunx playwright test --config " + shellArgument(config);
    const entries = [];
    for (const test of this.suite.allTests()) {
      if (test.outcome() !== "unexpected") continue;
      const file = path.relative(process.cwd(), test.location.file);
      const project = test.parent.project()?.name;
      const selectProject = project
        ? " --project " + shellArgument(project)
        : "";
      entries.push({
        names: [test.title],
        command:
          rerun +
          selectProject +
          " --retries=0 " +
          shellArgument(file + ":" + test.location.line),
      });
    }
    appendTestFailures(entries);
  }
}
