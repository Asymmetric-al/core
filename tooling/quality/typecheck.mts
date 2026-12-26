import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, rmdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { invokedDirectly } from "../../scripts/lib/invoked-directly.mjs";
import inventory from "./program-inventory.json" with { type: "json" };

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));

export const compiler = path.join(root, "node_modules/tsrs/bin/tsrs");

export function compilerEnvironment(
  inherited: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(
      Object.entries(inherited).filter(([key]) => !/^TSRS_/i.test(key)),
    ),
    TSRS_FAST: "0",
  };
}

function check(args: readonly string[]): number {
  const result = spawnSync(process.execPath, [compiler, ...args], {
    stdio: "inherit",
    env: compilerEnvironment(process.env),
  });

  if (result.error) {
    throw result.error;
  }

  return result.status ?? 1;
}

export function run(args: readonly string[]): number {
  const [option, project] = args;

  if (
    process.env.CI ||
    args.length !== 2 ||
    option !== "-p" ||
    !project ||
    process.cwd() !== root ||
    !inventory.programs.some(
      ({ config, gate }) =>
        config === project && gate === "bun run typecheck (typecheck:programs)",
    )
  ) {
    return check(args);
  }

  const info = path.join(root, ".tmp/tsrs", `${project}.tsbuildinfo`);
  const lock = `${info}.lock`;

  try {
    mkdirSync(path.dirname(info), { recursive: true });
    mkdirSync(lock);
  } catch {
    return check(args);
  }

  try {
    return check([...args, "--incremental", "--tsBuildInfoFile", info]);
  } finally {
    rmdirSync(lock);
  }
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
