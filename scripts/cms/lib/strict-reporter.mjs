import { writeFileSync } from "node:fs";
import path from "node:path";

export const happyFile = "cms-local-happy-path.spec.ts";
export const scopeFile = "cms-scope.local.spec.ts";

export default class StrictCmsReporter {
  results = [];

  onTestEnd(test, result) {
    const file = path.basename(test.location.file);

    if ([scopeFile, happyFile].includes(file)) {
      this.results.push({
        file,
        title: test.title,
        project: test.parent.project()?.name,
        status: result.status,
      });
    }
  }

  onEnd() {
    writeFileSync(process.env.CMS_LOCAL_RESULTS, JSON.stringify(this.results));
  }
}
