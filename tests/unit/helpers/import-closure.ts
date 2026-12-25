import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

const CODE = /\.[cm]?[jt]sx?$/;
const ENDINGS = ["", ".ts", ".tsx", ".mts", ".mjs", ".cjs", "/index.ts"];

function relativeImports(file: string): string[] {
  if (!CODE.test(file)) {
    return [];
  }

  return ts
    .preProcessFile(readFileSync(file, "utf-8"), true, true)
    .importedFiles.flatMap(({ fileName }) => {
      if (!fileName.startsWith(".")) {
        return [];
      }

      const target = path.posix.join(path.posix.dirname(file), fileName);

      const found = ENDINGS.map((ending) => target + ending).find(
        (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
      );

      return found ? [found] : [];
    });
}

export function importClosure(
  roots: readonly string[],
  follows: (file: string) => boolean,
): string[] {
  const reached = new Set(roots);

  for (const file of reached) {
    for (const imported of relativeImports(file).filter(follows)) {
      reached.add(imported);
    }
  }

  return [...reached].sort();
}
