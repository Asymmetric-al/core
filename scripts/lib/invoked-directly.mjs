import { realpathSync } from "node:fs";
import path from "node:path";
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

  const own = fileURLToPath(moduleUrl);

  try {
    return realpathSync(script) === realpathSync(own);
  } catch {
    return path.resolve(script) === own;
  }
}
