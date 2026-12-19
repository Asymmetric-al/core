import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const EVALUATED = /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/u;

export function invokedDirectly(
  moduleUrl,
  script = process.argv[1],
  execArgv = process.execArgv,
) {
  if (!script || execArgv.some((flag) => EVALUATED.test(flag))) {
    return false;
  }

  try {
    return realpathSync(script) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
