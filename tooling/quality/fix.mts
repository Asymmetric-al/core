import { constants } from "node:buffer";
import type {
  SpawnSyncOptionsWithBufferEncoding,
  SpawnSyncReturns,
} from "node:child_process";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { invokedDirectly } from "../../scripts/lib/invoked-directly.mjs";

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
    if (target.startsWith("-")) {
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

  const lintArgs = [
    path.join(root, "tooling/quality/lint.mts"),
    "--fix",
    ...paths,
  ];

  const firstPass = spawn(process.execPath, lintArgs, {
    cwd: process.cwd(),
    stdio: "pipe",
    shell: false,
    maxBuffer: constants.MAX_STRING_LENGTH,
  });

  if (stopped(firstPass) || firstPass.status === 2) {
    flushOutput(firstPass.stdout, firstPass.stderr);

    return 2;
  }

  let lintStatus = firstPass.status ?? 2;

  if (lintStatus === 1) {
    const secondPass = spawn(process.execPath, lintArgs, {
      cwd: process.cwd(),
      stdio: "inherit",
      shell: false,
    });

    if (stopped(secondPass) || secondPass.status === 2) {
      return 2;
    }

    lintStatus = secondPass.status ?? 2;
  } else {
    flushOutput(firstPass.stdout, firstPass.stderr);
  }

  const format = spawn(
    process.execPath,
    [
      path.join(root, "node_modules/oxfmt/bin/oxfmt"),
      "--no-error-on-unmatched-pattern",
      "--disable-nested-config",
      ...[".gitignore", ".prettierignore"].flatMap((file) => {
        const candidate = path.join(root, file);

        return existsSync(candidate) ? ["--ignore-path", candidate] : [];
      }),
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

  if (stopped(format) || format.status !== 0) {
    return 2;
  }

  return lintStatus;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = runFix(process.argv.slice(2));
}
