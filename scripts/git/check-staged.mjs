import { execFileSync } from "node:child_process";

import { checkQualityTools } from "../lib/quality-tools.mjs";

function changedPaths(...args) {
  return execFileSync(
    "git",
    [
      "--no-optional-locks",
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      ...args,
      "--",
    ],
    { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(Boolean);
}

const staged = new Set(changedPaths("--cached", "--diff-filter=ACMR"));

if (!checkQualityTools()) {
  process.exitCode = 1;
}

for (const file of changedPaths()) {
  if (staged.has(file)) {
    console.error(
      `Cannot check a partially staged file. Stage or set aside its remaining changes first: ${file}`,
    );
    process.exitCode = 1;
  }
}
