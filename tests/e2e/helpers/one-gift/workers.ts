import { spawn } from "node:child_process";
import { once } from "node:events";

import { repositoryRoot } from "../../../../playwright.root-dir.cjs";
import { serverEnv } from "../../../../scripts/e2e/server-env.mjs";
import { providerValues, requiredSetting, REROUTE } from "./settings";

export type WorkerName = "mail" | "money" | "receipts";

export function startWorker(name: WorkerName) {
  const child = spawn(
    "bun",
    [
      "--no-env-file",
      "--preload",
      REROUTE,
      "--preload",
      "./tests/e2e/helpers/server-only.mjs",
      "tests/e2e/helpers/one-gift/run-worker.ts",
      name,
    ],
    {
      cwd: repositoryRoot,
      env: {
        ...serverEnv({
          ...providerValues(),
          NEXT_PUBLIC_SUPABASE_URL: requiredSetting("NEXT_PUBLIC_SUPABASE_URL"),
          NEXT_PUBLIC_SUPABASE_ANON_KEY: requiredSetting(
            "NEXT_PUBLIC_SUPABASE_ANON_KEY",
          ),
          SUPABASE_SERVICE_ROLE_KEY: requiredSetting(
            "SUPABASE_SERVICE_ROLE_KEY",
          ),
          GUEST_GIVING_ENABLED: "true",
        }),
        NODE_ENV: "test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let output = "";

  const keep = (text: string) => {
    output += text;
  };

  child.stdout.setEncoding("utf-8").on("data", keep);
  child.stderr.setEncoding("utf-8").on("data", keep);

  const ended = once(child, "close").then(() => ({
    code: child.exitCode,
    signal: child.signalCode,
    output,
  }));

  return { child, ended };
}

export async function runWorker(name: WorkerName) {
  const { code, signal, output } = await startWorker(name).ended;

  if (code !== 0) {
    throw new Error(
      `The ${name} worker ended with ${signal ?? code}:\n${output.slice(-4000)}`,
    );
  }

  console.log(`${name} worker: ${output.trim().split("\n").at(-1)}`);
}
