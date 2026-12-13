import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");

export function runFix(args: string[]): number {
  const paths = args.filter((arg) => arg !== "--");
  if (paths.length === 0) {
    console.error("Run: bun run fix -- <paths...>");
    return 2;
  }

  for (const target of paths) {
    if (target.startsWith("-")) {
      console.error(`Unsupported fix option: ${target}`);
      return 2;
    }
    const resolved = path.resolve(process.cwd(), target);
    if (resolved === root) {
      console.error(
        `Refusing broad target "${target}". Name specific files or subdirectories instead.`,
      );
      return 2;
    }
  }

  const lint = spawnSync(
    process.execPath,
    [path.join(root, "tooling/quality/lint.mts"), "--fix", ...paths],
    {
      cwd: process.cwd(),
      stdio: "inherit",
      shell: false,
    },
  );
  if (lint.error || lint.signal || lint.status === 2) {
    return 2;
  }

  const format = spawnSync(
    process.execPath,
    [
      path.join(root, "node_modules/oxfmt/bin/oxfmt"),
      "--no-error-on-unmatched-pattern",
      "--disable-nested-config",
      "--write",
      "--",
      ...paths,
    ],
    {
      cwd: process.cwd(),
      stdio: "inherit",
      shell: false,
    },
  );
  if (format.error || format.signal || format.status !== 0) {
    return 2;
  }

  return lint.status ?? 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = runFix(process.argv.slice(2));
}
