import path from "node:path";
import { fileURLToPath } from "node:url";

import { appendTestFailures, shellArgument } from "./test-failure-summary.mjs";

const defaultConfig = fileURLToPath(
  new URL("../../vitest.config.mts", import.meta.url),
);

export default class VitestFailureSummary {
  configArgument = "";

  onInit(context) {
    const file = context.vite.config.configFile;
    if (file && file !== defaultConfig) {
      this.configArgument =
        " --config " + shellArgument(path.relative(context.config.root, file));
    }
  }

  onTestRunEnd(modules, errors, reason) {
    if (reason !== "failed") return;
    const entries = [];
    for (const module of modules) {
      if (module.state() !== "failed") continue;
      const names = [...module.children.allTests("failed")].map(
        (test) => test.fullName,
      );
      entries.push({
        names: names.length
          ? names
          : ["Module failed during collection or setup."],
        command:
          "bunx vitest run" +
          this.configArgument +
          " " +
          shellArgument("./" + module.relativeModuleId),
      });
    }
    if (!entries.length && errors.length) {
      entries.push({
        names: [
          "The runner reported an unhandled error before it identified a failing test.",
        ],
        command: "See the invocation in the failed step.",
      });
    }
    appendTestFailures(entries);
  }
}
