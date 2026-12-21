import { lstatSync } from "node:fs";
import path from "node:path";

const suppressionFiles = [
  "eslint-suppressions.json",
  "oxlint-suppressions.json",
];

export function usesQuery(manifest) {
  return [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ].some((field) =>
    Object.hasOwn(manifest[field] ?? {}, "@tanstack/react-query"),
  );
}

export function assertNoImplicitSuppressions(root, cwd) {
  for (const directory of new Set([root, cwd])) {
    for (const file of suppressionFiles) {
      const target = path.join(directory, file);

      if (lstatSync(target, { throwIfNoEntry: false })) {
        throw new Error(`Implicit lint suppressions are forbidden: ${target}`);
      }
    }
  }
}
