import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const IMPORTED =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](?<module>[^"']+)["']/gu;

const IN_ACCOUNTING = /(?:^|\/)accounting(?:\/|\.|$)/u;

export function appSources() {
  return execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--deduplicate",
      "--",
      "apps",
      "packages",
    ],
    { cwd: ROOT, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\n")
    .filter((file) => /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file))
    .toSorted();
}

export function accountingImportsOf(file: string, source: string) {
  if (IN_ACCOUNTING.test(file)) {
    return [];
  }

  const from = path.posix.dirname(file);

  return [...source.matchAll(IMPORTED)].flatMap(({ groups }) => {
    const module = groups?.module ?? "";

    const target = module.startsWith(".")
      ? path.posix.join(from, module)
      : module;

    return IN_ACCOUNTING.test(target) ? [`${file} imports ${module}`] : [];
  });
}

export const accountingImports = () =>
  appSources().flatMap((file) =>
    accountingImportsOf(file, readFileSync(path.resolve(ROOT, file), "utf-8")),
  );
