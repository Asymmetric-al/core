import { constants } from "node:buffer";
import type {
  SpawnSyncOptionsWithBufferEncoding,
  SpawnSyncReturns,
} from "node:child_process";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { invokedDirectly } from "../../scripts/lib/invoked-directly.mjs";
import { partiallyStaged, partitionTargets } from "./targets.mts";

const root = realpathSync(path.resolve(import.meta.dirname, "../.."));

type Spawn = (
  command: string,
  args: readonly string[],
  options: SpawnSyncOptionsWithBufferEncoding,
) => SpawnSyncReturns<Buffer>;

function canonical(target: string): string {
  const resolved = path.resolve(process.cwd(), target);

  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isSamePath(left: string, right: string): boolean {
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function stopped(result: SpawnSyncReturns<Buffer>): boolean {
  if (result.error) {
    process.stderr.write(`${result.error.message}\n`);
  }

  return result.error !== undefined || result.signal !== null;
}

function lintFailed(
  result: SpawnSyncReturns<Buffer>,
  checked: string[] = [],
): boolean {
  if (stopped(result) || (result.status !== 0 && result.status !== 1)) {
    return true;
  }

  if (!result.stderr?.length) {
    return false;
  }

  const notices = new Set(checked.map((file) => `Oxlint skipped: ${file}`));

  return result.stderr
    .toString()
    .trimEnd()
    .split(/\r?\n/u)
    .some((line) => !notices.has(line));
}

function flushOutput(stdout: Buffer | null, stderr: Buffer | null): void {
  if (stdout !== null && stdout.length > 0) {
    process.stdout.write(stdout);
  }

  if (stderr !== null && stderr.length > 0) {
    process.stderr.write(stderr);
  }
}

export function runFix(
  args: string[],
  { spawn = spawnSync }: { spawn?: Spawn } = {},
): number {
  const paths = args.filter((arg) => arg !== "--");

  if (paths.length === 0) {
    console.error("Run: bun run fix -- <paths...>");

    return 2;
  }

  for (const target of paths) {
    if (!target || target.startsWith("-")) {
      console.error(`Unsupported fix option: ${target}`);

      return 2;
    }

    if (isSamePath(canonical(target), root)) {
      console.error(
        `Refusing broad target "${target}". Name specific files or subdirectories instead.`,
      );

      return 2;
    }
  }

  const lint = (cwd: string, options: string[]) =>
    spawn(
      process.execPath,
      [path.join(root, "tooling/quality/lint.mts"), ...options],
      {
        cwd,
        stdio: "pipe",
        shell: false,
        maxBuffer: constants.MAX_STRING_LENGTH,
      },
    );

  const initial = lint(process.cwd(), ["--fix", ...paths]);

  if (lintFailed(initial)) {
    flushOutput(initial.stdout, initial.stderr);

    return 2;
  }

  let targets;

  try {
    const { included, ignored } = partitionTargets(
      root,
      paths.map((target) =>
        path.relative(root, path.resolve(target)).split(path.sep).join("/"),
      ),
    );

    if (!included.length) {
      throw new Error("No files to format after linting");
    }

    if (ignored.length) {
      process.stdout.write(
        `Skipped Git-ignored paths: ${ignored.join(", ")}\n`,
      );
    }

    targets = included;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));

    return 2;
  }

  const relative = targets.map((target) => `./${target}`);

  const format = (mode: "--write" | "--check") =>
    spawn(
      process.execPath,
      [
        path.join(root, "node_modules/oxfmt/bin/oxfmt"),
        "--config",
        "oxfmt.config.mts",
        "--no-error-on-unmatched-pattern",
        "--disable-nested-config",
        mode,
        "--",
        ...relative,
      ],
      {
        cwd: root,
        stdio: mode === "--write" ? "inherit" : "pipe",
        shell: false,
        maxBuffer: constants.MAX_STRING_LENGTH,
      },
    );

  const formatted = format("--write");

  if (stopped(formatted) || formatted.status !== 0) {
    return 2;
  }

  let repaired;
  let verifyOnly;

  try {
    verifyOnly = partiallyStaged(root, targets).length > 0;
    repaired = lint(root, verifyOnly ? relative : ["--fix", ...relative]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));

    return 2;
  }

  flushOutput(repaired.stdout, repaired.stderr);

  if (lintFailed(repaired, verifyOnly ? targets : [])) {
    return 2;
  }

  const checked = format("--check");
  const interrupted = stopped(checked);

  if (interrupted || checked.status !== 0) {
    flushOutput(checked.stdout, checked.stderr);

    const difference =
      !checked.stderr?.length ||
      checked.stdout?.includes("Format issues found") ||
      checked.stderr.includes("Format issues found");

    return !interrupted && checked.status === 1 && difference ? 1 : 2;
  }

  return repaired.status ?? 2;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = runFix(process.argv.slice(2));
}
