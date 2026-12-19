import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { invokedDirectly } from "../../scripts/lib/invoked-directly.mjs";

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

export function run(args: readonly string[]): number {
  const result = spawnSync(process.execPath, [compiler, ...args], {
    stdio: "inherit",
    env: compilerEnvironment(process.env),
  });

  if (result.error) {
    throw result.error;
  }

  return result.status ?? 1;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
