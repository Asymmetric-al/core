#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { devPort, parsePort } from "./next-dev.mjs";

export const INNGEST_CLI_PACKAGE = "inngest-cli@1.47.0";

export function inngestDevArgs(env = process.env) {
  const adminPort = devPort("admin", 3030, env);
  const configuredPort = env.CORE_DEV_INNGEST_PORT?.trim();

  return [
    "exec",
    "--yes",
    "--ignore-scripts=false",
    `--package=${INNGEST_CLI_PACKAGE}`,
    "--",
    "inngest",
    "dev",
    "--host",
    "127.0.0.1",
    ...(configuredPort
      ? ["--port", parsePort(configuredPort, "CORE_DEV_INNGEST_PORT")]
      : []),
    "--no-discovery",
    "-u",
    `http://127.0.0.1:${adminPort}/api/inngest`,
  ];
}

export function npmInvocation(
  args,
  platform = process.platform,
  env = process.env,
) {
  return platform === "win32"
    ? {
        command: env.ComSpec || "cmd.exe",
        args: ["/d", "/s", "/c", "npm", ...args],
      }
    : { command: "npm", args };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    const { command, args } = npmInvocation(inngestDevArgs());
    const child = spawn(command, args, { stdio: "inherit", shell: false });

    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.on(signal, () => child.kill(signal));
    }

    child.on("exit", (code, signal) => {
      process.exit(code ?? (signal ? 1 : 0));
    });
  } catch (error) {
    console.error(
      `error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
}
