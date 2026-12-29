import { writeFileSync } from "node:fs";
import path from "node:path";

export const happyFile = "cms-local-happy-path.spec.ts";
export const scopeFile = "cms-scope.local.spec.ts";

function hasSkippedStep(steps) {
  return steps.some(
    (step) =>
      step.annotations.some((annotation) => annotation.type === "skip") ||
      hasSkippedStep(step.steps),
  );
}

export default class StrictCmsReporter {
  results = [];

  onTestEnd(test, result) {
    const file = path.basename(test.location.file);

    if ([scopeFile, happyFile].includes(file)) {
      const annotations = result.annotations ?? test.annotations ?? [];

      const reloads = annotations.filter(
        (entry) => entry.type === "reload",
      ).length;

      this.results.push({
        file,
        title: test.title,
        project: test.parent.project()?.name,
        status:
          result.status === "passed" && hasSkippedStep(result.steps)
            ? "skipped"
            : result.status,
        reloads,
      });
    }
  }

  onEnd() {
    const target = process.env.CMS_LOCAL_RESULTS;

    if (!target) {
      throw new Error("Strict CMS reporter requires CMS_LOCAL_RESULTS.");
    }

    writeFileSync(
      target,
      JSON.stringify({
        runId: process.env.CMS_LOCAL_RUN_ID ?? null,
        cases: this.results,
      }),
    );
  }
}
