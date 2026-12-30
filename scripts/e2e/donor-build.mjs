import { statSync } from "node:fs";

export function builtInThisRun(
  file,
  startedAt = process.env.PUBLIC_RELEASE_STARTED_AT,
) {
  const built = statSync(file, { throwIfNoEntry: false });

  return Boolean(startedAt) && built?.mtimeMs >= Number(startedAt);
}
