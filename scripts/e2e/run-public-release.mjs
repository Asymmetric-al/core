#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";

import { authMailEnvFromStatus, statusArguments } from "./run-auth-mail.mjs";
import { testRunEnv } from "./server-env.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");

export function publicReleaseEnvFromStatus(output) {
  const stack = authMailEnvFromStatus(output);

  return {
    NEXT_PUBLIC_SUPABASE_URL: stack.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: stack.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: stack.SUPABASE_SERVICE_ROLE_KEY,
    PUBLIC_RELEASE_E2E_DB_URL: stack.E2E_AUTH_MAIL_DB_URL,
  };
}

export function publicReleaseRunEnv(suiteEnv, ambient = process.env) {
  return testRunEnv(suiteEnv, ambient);
}

function main(args) {
  const status = spawnSync(
    process.execPath,
    ["scripts/supabase-cli.mjs", ...statusArguments()],
    { cwd: repoRoot, encoding: "utf-8", shell: false },
  );

  if (status.error || status.status !== 0) {
    console.error(
      `error: could not read the local Supabase stack (\`supabase status\` exit ${status.status ?? status.error?.message}).`,
    );

    return 1;
  }

  let suiteEnv;

  try {
    suiteEnv = publicReleaseEnvFromStatus(status.stdout);
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : error}`);

    return 1;
  }

  const run = spawnSync(
    process.execPath,
    [
      "node_modules/@playwright/test/cli.js",
      "test",
      "-c",
      "playwright.public-release.config.ts",
      ...args,
    ],
    {
      cwd: repoRoot,
      env: publicReleaseRunEnv(suiteEnv),
      stdio: "inherit",
      shell: false,
    },
  );

  return run.status ?? 1;
}

if (invokedDirectly(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
