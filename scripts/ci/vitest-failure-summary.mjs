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
    if (reason !== "failed") {
      return;
    }

    const entries = [];

    for (const module of modules) {
      if (module.state() !== "failed") {
        continue;
      }

      const names = [...module.children.allTests("failed")].map(
        (test) => test.fullName,
      );

      if (!names.length) {
        names.push("Module failed during collection or setup.");
      }

      if (
        /\.(?:realstack|localstack|postgrest)\./.test(module.relativeModuleId)
      ) {
        const keys = Object.keys(process.env)
          .filter((key) =>
            /^(?:DATABASE_URL|[A-Z0-9_]+_DATABASE_URL)$/.test(key),
          )
          .sort();

        names.push(
          "Rerun against the migrated and seeded local database from the owning CI step. Set its database environment" +
            (keys.length
              ? ": " + keys.join(", ")
              : " before running this command") +
            ".",
        );
      }

      entries.push({
        names,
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
