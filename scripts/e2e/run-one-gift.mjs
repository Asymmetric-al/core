#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";

import { requireDisposableDatabase } from "../lib/environment-marker.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { authMailEnvFromStatus, statusArguments } from "./run-auth-mail.mjs";
import { testRunEnv } from "./server-env.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");

const PORT_NAMES = ["DONOR", "ADMIN", "MISSIONARY", "PROVIDERS"].map(
  (name) => `ONE_GIFT_${name}_PORT`,
);

export function oneGiftEnvFromStatus(output) {
  const stack = authMailEnvFromStatus(output, { linkIssuers: true });

  return {
    NEXT_PUBLIC_SUPABASE_URL: stack.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: stack.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: stack.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_SECRET_KEY: stack.SUPABASE_SECRET_KEY,
    ONE_GIFT_DB_URL: stack.E2E_AUTH_MAIL_DB_URL,
    ONE_GIFT_MAIL_URL: stack.E2E_AUTH_MAIL_URL,
  };
}

export function oneGiftRunEnv(suiteEnv, ambient = process.env) {
  const chosen = Object.fromEntries(
    [...PORT_NAMES, "ONE_GIFT_REUSE_BUILDS"].flatMap((name) =>
      ambient[name]?.trim() ? [[name, ambient[name].trim()]] : [],
    ),
  );

  return testRunEnv(
    {
      ...suiteEnv,
      ...chosen,
      ONE_GIFT_CHROME: ambient.ONE_GIFT_CHROME === "1" ? "1" : "0",
      ONE_GIFT_SEALING_KEY: randomBytes(32).toString("hex"),
      ONE_GIFT_WEBHOOK_SECRET: `whsec_${randomBytes(24).toString("hex")}`,
      ONE_GIFT_PAYLOAD_SECRET: randomBytes(24).toString("hex"),
      STRIPE_SECRET_KEY: "",
    },
    ambient,
  );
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
    suiteEnv = oneGiftEnvFromStatus(status.stdout);
    requireDisposableDatabase({
      databaseUrl: suiteEnv.ONE_GIFT_DB_URL,
      action: "run the one-gift journey on",
    });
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
      "tests/e2e/one-gift.config.ts",
      ...args,
    ],
    {
      cwd: repoRoot,
      env: oneGiftRunEnv(suiteEnv),
      stdio: "inherit",
      shell: false,
    },
  );

  return run.status ?? 1;
}

if (invokedDirectly(import.meta.url)) {
  process.exit(main(process.argv.slice(2).filter((arg) => arg !== "--")));
}
