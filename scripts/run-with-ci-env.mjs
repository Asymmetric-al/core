import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { isProtectedDeployment } from "../packages/env/src/target-env.ts";
import { appServerEnv } from "./e2e/server-env.mjs";
import { invokedDirectly } from "./lib/invoked-directly.mjs";

const DEFAULT_ENV = {
  ASYM_USE_CI_ENV_DEFAULTS: "1",
  SKIP_ENV_VALIDATION: "1",
  /**
   * Lets POST /api/auth/demo-account set the E2E cookie without real Supabase
   * sign-in. No E2E_AUTH_SECRET / E2E_AUTH_ALLOWED_SUPABASE_REFS needed: the
   * `example.supabase.co` placeholder below is a non-confidential datasource, so
   * the bypass auto-uses a built-in fallback key and is implicitly allowlisted.
   */
  E2E_AUTH_BYPASS: "true",
  E2E_AUTH_TENANT_ID: "00000000-0000-0000-0000-000000000001",
  ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "1",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
  PAYLOAD_SECRET: "ci-placeholder-payload-secret",
};

function getCommandParts(args = process.argv.slice(2)) {
  const separatorIndex = args.indexOf("--");

  if (separatorIndex !== -1) {
    return args.slice(separatorIndex + 1);
  }

  return args;
}

const STOPPABLE_APPS = new Set(["donor", "admin", "missionary"]);

function appServerNames(option) {
  const names = option.split("=")[1]?.split(",") ?? [];

  for (const name of names) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
      throw new Error(`Unknown variable name "${name}" in ${option}`);
    }
  }

  return names;
}

export function getWrapperOptions(args = process.argv.slice(2)) {
  const separatorIndex = args.indexOf("--");
  const options = { stopApps: [], memoryReport: false };

  if (separatorIndex === -1) {
    return options;
  }

  for (const option of args.slice(0, separatorIndex)) {
    if (option === "--memory-report") {
      options.memoryReport = true;
    } else if (/^--app-server(?:=|$)/.test(option)) {
      options.appServerNames = appServerNames(option);
    } else if (option.startsWith("--stop-e2e-apps=")) {
      for (const app of option.slice("--stop-e2e-apps=".length).split(",")) {
        if (!STOPPABLE_APPS.has(app)) {
          throw new Error(`Unknown app "${app}" in ${option}`);
        }

        options.stopApps.push(app);
      }
    } else {
      throw new Error(`Unknown option "${option}" before "--"`);
    }
  }

  return options;
}

export function stopE2eApps(
  apps,
  { env = process.env, repoRoot = process.cwd(), log = console.log } = {},
) {
  if (apps.length === 0) {
    return;
  }

  if (!env.RUNNER_TEMP) {
    log(
      `==> RUNNER_TEMP is not set, so this is not a CI job: no dev server is stopped (${apps.join(", ")})`,
    );

    return;
  }

  for (const app of apps) {
    if (!existsSync(path.join(env.RUNNER_TEMP, `${app}-dev.pid`))) {
      log(`==> No ${app} dev server of this job is running`);
      continue;
    }

    const result = spawnSync(
      "bash",
      [
        path.join(repoRoot, "scripts", "github", "e2e-dev-server.sh"),
        app,
        "stop",
      ],
      { stdio: "inherit", env },
    );

    if (result.status !== 0) {
      throw new Error(`Could not stop the ${app} dev server`);
    }

    log(`==> Stopped the ${app} dev server; its log is kept`);
  }
}

export function applyStoppedAppsEnv(env, apps) {
  if (apps.includes("donor")) {
    env.PLAYWRIGHT_INCLUDE_DONOR = "0";
  }

  return env;
}

export function printMemoryReport(label, { log = console.log } = {}) {
  log(`==> Memory ${label}`);

  if (process.platform !== "linux") {
    log(`(not measured on ${process.platform})`);

    return;
  }

  spawnSync("free", ["-h"], { stdio: "inherit" });
  spawnSync(
    "sh",
    ["-c", "ps -eo pid,rss,args --sort=-rss --cols 200 | head -n 6"],
    { stdio: "inherit" },
  );
}

export function parseEnvFile(content) {
  const parsed = {};

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const eqIndex = trimmed.indexOf("=");

    if (eqIndex <= 0) {
      continue;
    }

    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    parsed[key] = value;
  }

  return parsed;
}

function applyEnvValues(env, values) {
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(env, key)) {
      env[key] = value;
    }
  }
}

export function loadEnvFileWithFallback(
  absolutePath,
  { env = process.env, loadEnvFile = process.loadEnvFile } = {},
) {
  if (typeof loadEnvFile === "function" && env === process.env) {
    loadEnvFile(absolutePath);

    return;
  }

  applyEnvValues(env, parseEnvFile(readFileSync(absolutePath, "utf-8")));
}

export function loadLocalEnvFiles({
  repoRoot = process.cwd(),
  env = process.env,
  loadEnvFile = process.loadEnvFile,
} = {}) {
  // Explicit fixture mode must never import a developer's privileged inputs.
  // Normal local runs retain the existing opaque credential-loading behavior.
  if (env.ASYM_USE_CI_ENV_DEFAULTS === "1") {
    return;
  }

  const envCandidates = [".env.local", ".env"];

  for (const relativePath of envCandidates) {
    const absolutePath = path.join(repoRoot, relativePath);

    if (!existsSync(absolutePath)) {
      continue;
    }

    loadEnvFileWithFallback(absolutePath, { env, loadEnvFile });
  }
}

export function normalizeEnvForCommand(env, commandParts = []) {
  const launchesPlaywright = commandParts.some((part) =>
    part.includes("@playwright/test/cli.js"),
  );

  const launchesBuild = commandParts.includes("build");

  if (launchesPlaywright || env.FORCE_COLOR !== undefined) {
    delete env.NO_COLOR;
  }

  if (launchesBuild) {
    env.NODE_ENV = "production";
  }

  return env;
}

export function shouldUseShellForCommand(command, platform = process.platform) {
  return platform === "win32" && /\.(cmd|bat)$/i.test(command);
}

function quoteForCmd(argument) {
  return `"${String(argument).replaceAll('"', '""')}"`;
}

export function getSpawnCommand(
  command,
  commandArgs = [],
  { platform = process.platform, env = process.env } = {},
) {
  if (!shouldUseShellForCommand(command, platform)) {
    return { command, args: commandArgs };
  }

  const shell = env.ComSpec ?? env.COMSPEC ?? "cmd.exe";

  return {
    command: shell,
    args: [
      "/d",
      "/s",
      "/c",
      [command, ...commandArgs].map(quoteForCmd).join(" "),
    ],
  };
}

function getEnv(commandParts = []) {
  loadLocalEnvFiles();
  const env = { ...process.env };
  const protectedDeployment = isProtectedDeployment(env);

  for (const [key, value] of Object.entries(DEFAULT_ENV)) {
    if (
      protectedDeployment &&
      (key === "E2E_AUTH_BYPASS" || key === "E2E_AUTH_TENANT_ID")
    ) {
      continue;
    }

    if (!env[key]) {
      env[key] = value;
    }
  }

  return normalizeEnvForCommand(env, commandParts);
}

const commandParts = getCommandParts();
const isDirectExecution = invokedDirectly(import.meta.url);

if (isDirectExecution) {
  if (commandParts.length === 0) {
    console.error(
      "Usage: node scripts/run-with-ci-env.mjs [--stop-e2e-apps=<app,...>] [--memory-report] [--app-server[=<NAME,...>]] -- <command> [args...]",
    );
    process.exit(1);
  }

  let options;

  try {
    options = getWrapperOptions();
    stopE2eApps(options.stopApps);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  if (options.memoryReport) {
    printMemoryReport("before the command");
  }

  const [command, ...commandArgs] = commandParts;
  const spawnCommand = getSpawnCommand(command, commandArgs);

  const env = applyStoppedAppsEnv(getEnv(commandParts), options.stopApps);

  const result = spawnSync(spawnCommand.command, spawnCommand.args, {
    stdio: "inherit",
    env: options.appServerNames
      ? appServerEnv(options.appServerNames, env)
      : env,
  });

  if (options.memoryReport) {
    printMemoryReport("after the command");
  }

  if (result.error) {
    console.error(
      `Failed to start command "${command}": ${result.error.message}`,
    );
    process.exit(1);
  }

  if (result.signal) {
    process.kill(process.pid, result.signal);
    process.exit(1);
  }

  process.exit(result.status ?? 1);
}
