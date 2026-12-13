import { appendFileSync } from "node:fs";
import path from "node:path";

import { summarizeRun } from "./playwright-outcome-summary.mjs";
import {
  appendTestFailures,
  escapeSummaryText,
  shellArgument,
} from "./test-failure-summary.mjs";

function plural(count, word) {
  return count + " " + word + (count === 1 ? "" : "s");
}

export default class PlaywrightFailureSummary {
  onBegin(config, suite) {
    this.config = config;
    this.suite = suite;
    const file = process.env.GITHUB_STEP_SUMMARY;

    if (!file) {
      return;
    }

    appendFileSync(
      file,
      [
        "### " + escapeSummaryText(this.heading()),
        "",
        "Started " +
          plural(suite.allTests().length, "test") +
          ". Incomplete unless an outcome line follows.",
        "",
      ].join("\n") + "\n",
    );
  }

  heading() {
    const config = this.config?.configFile
      ? path.relative(process.cwd(), this.config.configFile)
      : "Playwright";

    const projects = [
      ...new Set(
        this.suite
          .allTests()
          .map((test) => test.parent?.project?.()?.name)
          .filter(Boolean),
      ),
    ];

    return (
      "Browser tests: " +
      config +
      (projects.length ? " (" + projects.join(", ") + ")" : "")
    );
  }

  onEnd(result) {
    if (!this.suite) {
      return;
    }

    this.reportOutcome(result.status);

    if (result.status === "passed") {
      return;
    }

    const config = path.relative(process.cwd(), this.config.configFile);

    const rerun =
      config === "playwright.auth-mail.config.ts"
        ? "bun run test:e2e:auth-mail"
        : "bunx playwright test --config " + shellArgument(config);

    const entries = [];

    for (const test of this.suite.allTests()) {
      if (test.outcome() !== "unexpected") {
        continue;
      }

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

  reportOutcome(status) {
    const { headline, details } = summarizeRun(this.suite.allTests(), status);
    const file = process.env.GITHUB_STEP_SUMMARY;

    if (!file) {
      process.stdout.write(
        [this.heading(), headline, ...details].join("\n") + "\n",
      );

      return;
    }

    const lines = ["**" + escapeSummaryText(headline) + "**", ""];

    if (details.length) {
      lines.push(
        "<pre>" + escapeSummaryText(details.join("\n")) + "</pre>",
        "",
      );
    }

    appendFileSync(file, lines.join("\n") + "\n");
  }
}
