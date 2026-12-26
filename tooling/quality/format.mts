import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { invokedDirectly } from "../../scripts/lib/invoked-directly.mjs";
import {
  checkFixScope,
  checkPathCase,
  repoPath,
  smallFileBatchLimit,
} from "./lint.mts";
import { partitionTargets } from "./targets.mts";

const root = realpathSync(path.resolve(import.meta.dirname, "../.."));
const formatter = path.join(root, "node_modules/oxfmt/bin/oxfmt");

function oxfmt(
  paths: string[],
  mode: "--write" | "--check",
  hasDirectory = false,
) {
  const result = spawnSync(
    process.execPath,
    [
      formatter,
      "--config",
      "oxfmt.config.mts",
      "--disable-nested-config",
      "--no-error-on-unmatched-pattern",
      ...(!hasDirectory && paths.length <= smallFileBatchLimit
        ? ["--threads=1"]
        : []),
      mode,
      "--",
      ...paths.map((file) => `./${file}`),
    ],
    { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024, shell: false },
  );

  if (result.error) {
    throw result.error;
  }

  const report = stripVTControlCharacters(result.stdout).trimEnd();

  const footer = /Finished in .+ on (\d+) files? using \d+ threads?\.$/.exec(
    report,
  );

  const count = Number(footer?.[1]);

  if (
    !Number.isSafeInteger(count) ||
    (result.status !== 0 && !(mode === "--check" && result.status === 1)) ||
    (result.stderr &&
      !(
        count === 0 &&
        result.stderr.trim() === "No files found matching the given patterns."
      ))
  ) {
    throw new Error(
      result.stderr ||
        result.stdout ||
        `Oxfmt stopped with ${result.signal ?? result.status}`,
    );
  }

  return { count, status: result.status, output: result.stdout };
}

function inspect(paths: string[], changed: boolean, directory: boolean) {
  const result = oxfmt(paths, "--check", directory);

  if (directory ? result.count > 0 : result.count === paths.length) {
    return result;
  }

  if (changed && result.count < paths.length) {
    process.stderr.write(
      `Skipped ${paths.length - result.count} excluded or unsupported changed files.\n`,
    );

    return result;
  }

  const missed =
    paths.length === 1
      ? paths
      : paths.filter((file) => oxfmt([file], "--check").count === 0);

  throw new Error(
    `Oxfmt matched ${result.count} files. Check ignored, excluded or unsupported paths: ${(missed.length ? missed : paths).join(", ")}`,
  );
}

function runFormat([mode, ...args]: string[]) {
  const changed = mode === "--changed";
  const explicit = args.length > 0;

  if (args[0] === "--") {
    args.shift();
  }

  if (mode !== "--check" && mode !== "--write" && !changed) {
    throw new Error("Expected --check, --write or --changed");
  }

  if (!args.length && (mode !== "--check" || explicit)) {
    throw new Error(
      "Name explicit paths. Use bun run format -- . for the whole repository.",
    );
  }

  const files = new Set<string>();
  const directories = new Set<string>();

  for (const arg of args) {
    if (!arg || arg.startsWith("-")) {
      throw new Error(`Expected a file or directory, received "${arg}"`);
    }

    const file = repoPath(arg);
    const info = statSync(path.join(root, file), { throwIfNoEntry: false });

    if (!info?.isFile() && !info?.isDirectory()) {
      throw new Error(`No file or directory matches ${arg}`);
    }

    checkPathCase(file);

    if (info.isDirectory()) {
      directories.add(file);
    } else {
      files.add(file);
    }
  }

  if (!explicit) {
    directories.add(".");
  }

  const { included: targets, ignored } = partitionTargets(root, [
    ...files,
    ...directories,
  ]);

  if (ignored.length) {
    if (!changed) {
      throw new Error(`Git-ignored paths: ${ignored.join(", ")}`);
    }

    process.stderr.write(
      `Skipped Git-ignored changed paths: ${ignored.join(", ")}\n`,
    );

    for (const file of ignored) {
      files.delete(file);
      directories.delete(file);
    }

    if (!targets.length) {
      process.stdout.write("Matched 0 files.\n");

      return 0;
    }
  }

  if (mode === "--write") {
    checkFixScope(targets);
  }

  const checks = [...directories].map((dir) => inspect([dir], false, true));

  if (files.size) {
    checks.push(inspect([...files], changed, false));
  }

  const needsFormatting = checks.some((check) => check.status !== 0);

  if (mode === "--write" && needsFormatting) {
    process.stdout.write(oxfmt(targets, mode, directories.size > 0).output);

    return 0;
  }

  for (const check of checks) {
    process.stdout.write(check.output);
  }

  return needsFormatting ? 1 : 0;
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = runFormat(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
