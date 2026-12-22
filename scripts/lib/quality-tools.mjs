import { readFileSync } from "node:fs";

import manifest from "../../package.json" with { type: "json" };

export function qualityToolProblems() {
  const problems = [];

  for (const tool of [
    "ultracite",
    "oxlint",
    "oxfmt",
    "tsrs",
    "turbo",
    "eslint",
    "eslint-plugin-turbo",
    "lint-staged",
    "husky",
  ]) {
    const expected = manifest.devDependencies[tool];

    const file = new URL(
      `../../node_modules/${tool}/package.json`,
      import.meta.url,
    );

    try {
      const { version } = JSON.parse(readFileSync(file, "utf-8"));

      if (version !== expected) {
        problems.push(`${tool} needs ${expected}, found ${version}.`);
      }
    } catch (error) {
      problems.push(`Cannot read ${tool}@${expected}. ${error.message}`);
    }
  }

  return problems;
}
