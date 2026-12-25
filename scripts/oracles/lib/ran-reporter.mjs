import { writeFileSync } from "node:fs";

export const RAN_FILE_VARIABLE = "CORE_ORACLE_RAN_FILE";

const countOf = (module, state) => [...module.children.allTests(state)].length;

export default class RanReporter {
  onTestRunEnd(modules) {
    const ran = modules.reduce(
      (sum, module) =>
        sum + countOf(module, "passed") + countOf(module, "failed"),
      0,
    );

    writeFileSync(process.env[RAN_FILE_VARIABLE], String(ran));
  }
}
