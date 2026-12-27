import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

export const ACCOUNTING_SCHEDULES = {
  "packages/api/src/workflows/functions/giving-contract-check.ts":
    "It tells accounting every night that the gifts Giving posted are sound. Nothing in giving waits for it.",
  "packages/api/src/workflows/functions/settlement-schedule.ts":
    "It reads the processor's settlements for accounting on a timer. A schedule has its place among the workflow functions, and nothing in giving waits for it.",
} as const;

const IMPORTED =
  /\b(?:from|import|require)(?:\s|\(|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*["'`](?<module>[^"'`]+)["'`]/gu;

const ASKED = /["'`](?!@asym\/)[^"'`\s]*\/api\/admin\/accounting(?=[/?"'`$])/u;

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
  if (IN_ACCOUNTING.test(file) || Object.hasOwn(ACCOUNTING_SCHEDULES, file)) {
    return [];
  }

  const from = path.posix.dirname(file);

  const imports = [...source.matchAll(IMPORTED)].flatMap(({ groups }) => {
    const module = groups?.module ?? "";

    const target = module.startsWith(".")
      ? path.posix.join(from, module)
      : module;

    return IN_ACCOUNTING.test(target) ? [`${file} imports ${module}`] : [];
  });

  return ASKED.test(source)
    ? [...imports, `${file} asks /api/admin/accounting`]
    : imports;
}

export const accountingImports = () =>
  appSources().flatMap((file) =>
    accountingImportsOf(file, readFileSync(path.resolve(ROOT, file), "utf-8")),
  );
