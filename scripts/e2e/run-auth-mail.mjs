#!/usr/bin/env node
/**
 * Runs the Supabase Auth email journeys (`playwright.auth-mail.config.ts`:
 * password recovery in all three apps, sign-up confirmation on two hosts of
 * the donor portal) against a running local Supabase stack and its mail
 * catcher. `bun run test:e2e:auth-mail [-- <playwright args>]`.
 *
 * Reads the stack's URL, keys, database and mail catcher from `supabase status`, through
 * the repository's CLI wrapper, and hands them to Playwright and the dev
 * servers it starts under the names they read. It fails when it cannot read
 * them, instead of letting every journey skip. Set AUTH_MAIL_SUPABASE_WORKDIR
 * to read a stack started with `--workdir` (a scratch copy with its own ports).
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { runStrictCases } from "../cms/lib/strict-cases.mjs";
import { requireStrictSettings } from "../cms/lib/strict-scope.mjs";
import { requireDisposableDatabase } from "../lib/environment-marker.mjs";
import { authMailPorts } from "./auth-mail-ports.mjs";
import { testRunEnv } from "./server-env.mjs";

import {
  LOOPBACK_DATABASE_HOSTS,
  isLoopbackDatabaseUrl,
} from "../../packages/env/src/database-url.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");

/** `supabase status -o env` name → the name the apps and journeys read. */
const STATUS_NAMES = {
  API_URL: "NEXT_PUBLIC_SUPABASE_URL",
  ANON_KEY: "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  SERVICE_ROLE_KEY: "SUPABASE_SERVICE_ROLE_KEY",
  MAILPIT_URL: "E2E_AUTH_MAIL_URL",
  // The journeys give each person the membership its app needs (AL-2675);
  // only the database holds memberships, and authz is not on the Data API.
  DB_URL: "E2E_AUTH_MAIL_DB_URL",
};

const STORAGE_NAMES = {
  STORAGE_S3_URL: "LOCAL_STACK_S3_URL",
  S3_PROTOCOL_REGION: "LOCAL_STACK_S3_REGION",
  S3_PROTOCOL_ACCESS_KEY_ID: "LOCAL_STACK_S3_KEY_ID",
  S3_PROTOCOL_ACCESS_KEY_SECRET: "LOCAL_STACK_S3_KEY",
};

const LINK_ISSUER_NAMES = { SECRET_KEY: "SUPABASE_SECRET_KEY" };

const START_HINT =
  "Start the local stack first: `bun run supabase -- start` (see docs/guides/development/getting-started.md).";

export function statusArguments(env = process.env) {
  const workdir = env.AUTH_MAIL_SUPABASE_WORKDIR?.trim();

  return ["status", "-o", "env", ...(workdir ? ["--workdir", workdir] : [])];
}

/** The suite's environment from `supabase status -o env` output. Throws, naming no value. */
export function authMailEnvFromStatus(
  output,
  { linkIssuers = false, publishableKey = false, storageKeys = false } = {},
) {
  const names = {
    ...STATUS_NAMES,
    ...(linkIssuers && LINK_ISSUER_NAMES),
    ...(storageKeys && STORAGE_NAMES),
    ...(publishableKey && {
      PUBLISHABLE_KEY: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    }),
  };

  const reported = {};

  for (const line of String(output).split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim());

    if (match) {
      reported[match[1]] = match[2];
    }
  }

  const missing = Object.keys(names).filter((name) => !reported[name]);

  if (missing.length > 0) {
    throw new Error(
      `the local Supabase stack did not report ${missing.join(", ")}. ${START_HINT}`,
    );
  }

  const addresses = ["API_URL", "MAILPIT_URL", "DB_URL"];

  if (storageKeys) {
    addresses.push("STORAGE_S3_URL");
  }

  for (const name of addresses) {
    const local =
      name === "DB_URL"
        ? isLoopbackDatabaseUrl(reported[name])
        : LOOPBACK_DATABASE_HOSTS.includes(new URL(reported[name]).hostname);

    if (!local) {
      throw new Error(
        `${name} is not on this machine; the auth email journeys run only against a local Supabase stack.`,
      );
    }
  }

  return Object.fromEntries(
    Object.entries(names).map(([from, to]) => [to, reported[from]]),
  );
}

export function authMailDeliveryEnv(env = process.env) {
  return {
    AUTH_MAIL_RESEND_ENCRYPTION_KEY:
      env.AUTH_MAIL_RESEND_ENCRYPTION_KEY?.trim() ||
      randomBytes(32).toString("hex"),
    AUTH_MAIL_RESEND_WEBHOOK_SECRET:
      env.AUTH_MAIL_RESEND_WEBHOOK_SECRET?.trim() ||
      `whsec_${randomBytes(24).toString("base64")}`,
    AUTH_MAIL_MAIL_PORT: env.AUTH_MAIL_MAIL_PORT?.trim() || "3199",
  };
}

export function authMailCmsEnv(env) {
  const ports = authMailPorts(env);
  const admin = `http://localhost:${ports.admin}`;
  const donor = `http://localhost:${ports.donor}`;

  return {
    DATABASE_URL: env.E2E_AUTH_MAIL_DB_URL,
    PAYLOAD_DATABASE_URI: env.E2E_AUTH_MAIL_DB_URL,
    PAYLOAD_MIGRATION_DATABASE_URI: "",
    SUPABASE_DB_URL: env.E2E_AUTH_MAIL_DB_URL,
    E2E_AUTH_BYPASS: env.E2E_AUTH_BYPASS?.trim() || "false",
    DEMO_ADMIN_EMAIL: env.DEMO_ADMIN_EMAIL,
    DEMO_PASSWORD: env.DEMO_PASSWORD,
    DEMO_ONLY_LOGIN: "",
    DONOR_APP_URL: donor,
    CMS_LOCAL_DEFAULT_TENANT_SLUG: "give-hope-demo",
    ALLOW_DEMO_ACCOUNTS: "true",
    PAYLOAD_SECRET: randomBytes(32).toString("hex"),
    PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
    NEXT_PUBLIC_DONOR_URL: donor,
    PLAYWRIGHT_ADMIN_BASE_URL: admin,
    PLAYWRIGHT_ADMIN_URL: admin,
    PLAYWRIGHT_BASE_URL: donor,
    PLAYWRIGHT_DONOR_URL: donor,
    PLAYWRIGHT_MISSIONARY_BASE_URL: `http://localhost:${ports.missionary}`,
  };
}

export function authMailRunEnv(suiteEnv, ambient = process.env) {
  const env = testRunEnv(
    { ...suiteEnv, ...authMailDeliveryEnv(ambient) },
    ambient,
  );

  return env.CMS_LOCAL_STRICT === "1"
    ? { ...env, ...authMailCmsEnv(env) }
    : env;
}

function main(args) {
  const status = spawnSync(
    process.execPath,
    ["scripts/supabase-cli.mjs", ...statusArguments()],
    { cwd: repoRoot, encoding: "utf-8", shell: false },
  );

  if (status.error || status.status !== 0) {
    console.error(
      `error: could not read the local Supabase stack (\`supabase status\` exit ${status.status ?? status.error?.message}). ${START_HINT}`,
    );

    return 1;
  }

  let suiteEnv;

  try {
    suiteEnv = authMailEnvFromStatus(status.stdout, { linkIssuers: true });
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : error}`);

    return 1;
  }

  const env = authMailRunEnv(suiteEnv);

  if (env.CMS_LOCAL_STRICT === "1") {
    requireStrictSettings(env);
    requireDisposableDatabase({
      databaseUrl: env.PAYLOAD_DATABASE_URI,
      action: "prepare strict CMS cases on",
    });

    for (const script of ["cms:migrate", "cms:fixtures"]) {
      const setup = spawnSync("bun", ["run", script], {
        cwd: repoRoot,
        env,
        stdio: "inherit",
      });

      if (setup.status !== 0) {
        return setup.status ?? 1;
      }
    }

    runStrictCases(env, args);

    return 0;
  }

  const run = spawnSync(
    process.execPath,
    [
      "node_modules/@playwright/test/cli.js",
      "test",
      "-c",
      "playwright.auth-mail.config.ts",
      ...args,
    ],
    {
      cwd: repoRoot,
      env,
      stdio: "inherit",
      shell: false,
    },
  );

  return run.status ?? 1;
}

if (invokedDirectly(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
