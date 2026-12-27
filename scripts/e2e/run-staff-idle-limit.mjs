#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { stubAppEnv, testRunEnv } from "./server-env.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");

const ANSWER_LIMIT_MS = 300_000;
const SPEC = "tests/e2e/staff-idle-limit.spec.ts";

const SPECS_ON_THE_SAME_BUILD = [
  "tests/e2e/admin-tenant-address.spec.ts",
  "tests/e2e/admin-request-scope.spec.ts",
  "tests/e2e/staff-session-ended-notice.spec.ts",
];

const TASKKILL_NOT_FOUND = 128;

export function runnerPorts(env = process.env) {
  return {
    stub: Number(env.STAFF_IDLE_E2E_STUB_PORT || 24_397),
    admin: Number(env.STAFF_IDLE_E2E_ADMIN_PORT || 24_452),
  };
}

export function runnerEnv(ports, env = process.env) {
  const stub = `http://127.0.0.1:${ports.stub}`;

  return testRunEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: stub,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "stub-anon-key",
      E2E_SUPABASE_STUB_URL: stub,
      EVE_BASE_URL: "http://127.0.0.1:9",
      ASYM_USE_CI_ENV_DEFAULTS: "1",
      PAYLOAD_DATABASE_URI: undefined,
      PAYLOAD_SECRET: "staff-idle-limit-e2e-payload-secret",
      PLAYWRIGHT_REUSE_EXISTING_SERVER: "1",
      PLAYWRIGHT_REQUIRE_EXISTING_SERVER: "1",
      PLAYWRIGHT_ADMIN_BASE_URL: `http://localhost:${ports.admin}`,
    },
    env,
  );
}

export function specArguments(args = [], spec = SPEC) {
  return [
    "scripts/run-with-ci-env.mjs",
    "--",
    "node",
    "node_modules/@playwright/test/cli.js",
    "test",
    "-c",
    "playwright.admin.config.ts",
    spec,
    "--project=admin-boneyard",
    "--retries=0",
    `--output=test-results/${path.basename(spec, ".spec.ts")}`,
    ...args,
  ];
}

/**
 * @param {string[]} args Playwright arguments for the idle limit spec, which then runs alone.
 * @param {{ runSpec: (command: string[]) => number, resetStub: () => Promise<void> }} steps How to run one spec, and how to give the stub its rows and its clock back.
 * @returns {Promise<number>} The first exit code that is not 0, or 0.
 */
export async function runSpecs(args, { runSpec, resetStub }) {
  let code = runSpec(specArguments(args));

  if (args.length > 0) {
    return code;
  }

  for (const spec of SPECS_ON_THE_SAME_BUILD) {
    await resetStub();
    const specCode = runSpec(specArguments([], spec));
    code ||= specCode;
  }

  return code;
}

function start(args, env) {
  return spawn(process.execPath, args, {
    cwd: repoRoot,
    env,
    stdio: "inherit",
    detached: process.platform !== "win32",
    shell: false,
  });
}

/**
 * @param {{ pid?: number, exitCode: number | null, signalCode: string | null }} child The spawned process whose tree to stop.
 * @param {{ platform?: string, kill?: (pid: number, signal: string) => unknown, runSync?: (command: string, args: string[], options: { encoding: "utf8" }) => { status: number | null, stderr?: string, error?: Error } }} [options] Platform and process seams for tests.
 * @returns {string | null} Why the tree could not be stopped, or null once it is stopped.
 */
export function stopTree(
  child,
  {
    platform = process.platform,
    kill = (pid, signal) => process.kill(pid, signal),
    runSync = (command, args, options) => spawnSync(command, args, options),
  } = {},
) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return null;
  }

  if (platform === "win32") {
    const result = runSync(
      "taskkill",
      ["/pid", String(child.pid), "/T", "/F"],
      { encoding: "utf-8" },
    );

    if (result.status === 0 || result.status === TASKKILL_NOT_FOUND) {
      return null;
    }

    const reason =
      result.error?.message ||
      result.stderr?.trim() ||
      `taskkill exited ${result.status}`;

    return `could not stop process ${child.pid}: ${reason}`;
  }

  try {
    kill(-child.pid, "SIGTERM");

    return null;
  } catch (error) {
    if (error?.code === "ESRCH") {
      return null;
    }

    return `could not stop process group ${child.pid}: ${error?.message ?? error}`;
  }
}

/** @param {string} nextDir The app's .next directory, whose dev cache is kept. */
export function clearBuildOutput(nextDir) {
  if (!existsSync(nextDir)) {
    return;
  }

  for (const entry of readdirSync(nextDir)) {
    if (entry !== "dev") {
      rmSync(path.join(nextDir, entry), { recursive: true, force: true });
    }
  }
}

function run(args, env) {
  return (
    spawnSync(process.execPath, args, {
      cwd: repoRoot,
      env,
      stdio: "inherit",
      shell: false,
    }).status ?? 1
  );
}

async function answers(url, child) {
  const until = Date.now() + ANSWER_LIMIT_MS;

  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return false;
    }

    try {
      await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });

      return true;
    } catch {
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });
    }
  }

  return false;
}

async function serveAndTest(args, ports, env, children) {
  const stub = start(["tests/e2e/fixtures/supabase-stub.mjs"], {
    ...env,
    SUPABASE_STUB_PORT: String(ports.stub),
  });

  children.push(stub);

  if (!(await answers(`http://127.0.0.1:${ports.stub}/`, stub))) {
    console.error("error: the Supabase stub did not answer.");

    return 1;
  }

  console.log(
    "==> Mission Control: production build against the Supabase stub",
  );
  clearBuildOutput(path.join(repoRoot, "apps/admin/.next"));
  rmSync(path.join(repoRoot, "packages/eve-runtime/.eve"), {
    recursive: true,
    force: true,
  });

  const appEnv = stubAppEnv(env);

  const built = run(
    [
      "scripts/run-with-ci-env.mjs",
      "--",
      "bun",
      "--no-env-file",
      "run",
      "--cwd",
      "apps/admin",
      "build",
    ],
    appEnv,
  );

  if (built !== 0) {
    return built;
  }

  const server = start(
    [
      "scripts/run-with-ci-env.mjs",
      "--",
      "bun",
      "--no-env-file",
      "run",
      "--cwd",
      "apps/admin",
      "start",
      "--",
      "--port",
      String(ports.admin),
      "--hostname",
      "localhost",
    ],
    {
      ...appEnv,
      NODE_OPTIONS: [env.NODE_OPTIONS, "--dns-result-order=ipv4first"]
        .filter(Boolean)
        .join(" "),
    },
  );

  children.push(server);

  if (!(await answers(`http://localhost:${ports.admin}/login`, server))) {
    console.error("error: the Mission Control build did not answer.");

    return 1;
  }

  return runSpecs(args, {
    runSpec: (command) => run(command, env),
    resetStub: async () => {
      const answer = await fetch(
        `http://127.0.0.1:${ports.stub}/__stub/reset`,
        { method: "POST", signal: AbortSignal.timeout(30_000) },
      );

      if (!answer.ok) {
        throw new Error(`The Supabase stub's reset answered ${answer.status}`);
      }
    },
  });
}

async function main(args) {
  const ports = runnerPorts();
  const env = runnerEnv(ports);
  const children = [];

  const stopAll = () => {
    let stopped = true;

    for (const child of children) {
      const failure = stopTree(child);

      if (failure) {
        console.error(`error: ${failure}`);
        stopped = false;
      }
    }

    return stopped;
  };

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => {
      stopAll();
      process.exit(1);
    });
  }

  let code = 1;

  try {
    code = await serveAndTest(args, ports, env, children);
  } finally {
    if (!stopAll() && code === 0) {
      code = 1;
    }
  }

  return code;
}

if (invokedDirectly(import.meta.url)) {
  const args = process.argv.slice(2);
  process.exitCode = await main(args[0] === "--" ? args.slice(1) : args);
}
