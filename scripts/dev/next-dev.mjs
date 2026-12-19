#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function devPortVariable(app) {
  return `CORE_DEV_${app.toUpperCase().replaceAll("-", "_")}_PORT`;
}

export function parsePort(value, source) {
  const text = String(value);

  if (!/^[1-9]\d*$/.test(text) || Number(text) > 65_535) {
    throw new Error(`${source} must be a TCP port (1-65535), not ${text}`);
  }

  return text;
}

export function devPort(app, defaultPort, env = process.env) {
  const variable = devPortVariable(app);
  const configured = env[variable]?.trim();

  return configured
    ? parsePort(configured, variable)
    : parsePort(String(defaultPort), `the default port of ${app}`);
}

export function nextDevArgs({
  app,
  defaultPort,
  extra = [],
  env = process.env,
}) {
  return [
    "dev",
    "--port",
    devPort(app, defaultPort, env),
    ...extra.map(String),
  ];
}

function start([app, defaultPort, ...extra]) {
  if (!app || !defaultPort) {
    console.error(
      "usage: node scripts/dev/next-dev.mjs <app> <default port> [next dev options]",
    );
    process.exit(2);
  }

  const args = nextDevArgs({ app, defaultPort, extra });

  const nextCli = createRequire(
    path.join(process.cwd(), "package.json"),
  ).resolve("next/dist/bin/next");

  const child = spawn(process.execPath, [nextCli, ...args], {
    stdio: "inherit",
    shell: false,
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
  }

  child.on("exit", (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    start(process.argv.slice(2));
  } catch (error) {
    console.error(
      `error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
}
