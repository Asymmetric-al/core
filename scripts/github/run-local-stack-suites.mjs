import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { authMailEnvFromStatus } from "../e2e/run-auth-mail.mjs";

const ROOT = "tests/unit/acceptance";
const sources = {
  required: () => "1",
  API_URL: (s) => s.NEXT_PUBLIC_SUPABASE_URL,
  DB_URL: (s) => s.E2E_AUTH_MAIL_DB_URL,
  MAILPIT_URL: (s) => s.E2E_AUTH_MAIL_URL,
  ANON_KEY: (s) => s.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  SERVICE_ROLE_KEY: (s) => s.SUPABASE_SERVICE_ROLE_KEY,
};
const profiles = {
  missionary: {
    API_URL: ["MISSIONARY_IT_SUPABASE_URL"],
    DB_URL: ["MISSIONARY_IT_ADMIN_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["MISSIONARY_IT_SERVICE_ROLE_KEY"],
  },
  tenant: {
    API_URL: ["WP3_TENANT_IT_URL"],
    DB_URL: ["WP3_TENANT_IT_DATABASE_URL"],
    ANON_KEY: ["WP3_TENANT_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["WP3_TENANT_IT_SERVICE_KEY"],
  },
  identity: {
    API_URL: ["WP5_IDENTITY_IT_URL"],
    DB_URL: ["WP5_IDENTITY_IT_DATABASE_URL"],
    ANON_KEY: ["WP5_IDENTITY_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["WP5_IDENTITY_IT_SERVICE_KEY"],
  },
  workerGift: {
    API_URL: ["WP5_IDENTITY_IT_URL"],
    DB_URL: ["WP5_IDENTITY_IT_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["WP5_IDENTITY_IT_SERVICE_KEY"],
  },
  field: {
    required: ["FIELD_POLICY_IT_REQUIRED"],
    API_URL: ["FIELD_POLICY_IT_SUPABASE_URL", "APP_HEALTH_IT_SUPABASE_URL"],
    ANON_KEY: ["FIELD_POLICY_IT_ANON_KEY", "APP_HEALTH_IT_ANON_KEY"],
  },
  crm: {
    required: ["CRM_READ_IT_REQUIRED"],
    API_URL: ["CRM_READ_IT_SUPABASE_URL"],
    DB_URL: ["CRM_READ_IT_ADMIN_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["CRM_READ_IT_AUDIT_KEY"],
    ANON_KEY: ["CRM_READ_IT_ANON_KEY"],
  },
  care: {
    required: ["MEMBER_CARE_IT_REQUIRED"],
    API_URL: ["MEMBER_CARE_IT_SUPABASE_URL"],
    DB_URL: ["MEMBER_CARE_IT_ADMIN_DATABASE_URL"],
    ANON_KEY: ["MEMBER_CARE_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["MEMBER_CARE_IT_SERVICE_ROLE_KEY"],
  },
  demoCare: {
    required: ["DEMO_CARE_IT_REQUIRED"],
    API_URL: ["DEMO_CARE_IT_SUPABASE_URL"],
    DB_URL: ["DEMO_CARE_IT_ADMIN_DATABASE_URL"],
    ANON_KEY: ["DEMO_CARE_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["DEMO_CARE_IT_SERVICE_ROLE_KEY"],
  },
  database: {
    DB_URL: ["TENANT_GUARD_IT_ADMIN_DATABASE_URL"],
  },
  media: {
    API_URL: ["WP6_MEDIA_IT_URL"],
    DB_URL: ["WP6_MEDIA_IT_DATABASE_URL"],
    ANON_KEY: ["WP6_MEDIA_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["WP6_MEDIA_IT_SERVICE_KEY"],
  },
  contributions: {
    API_URL: ["WP8A_REST_IT_URL"],
    DB_URL: ["WP8A_REST_IT_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["WP8A_REST_IT_SERVICE_KEY"],
    ANON_KEY: ["WP8A_REST_IT_ANON_KEY"],
  },
  authority: {
    API_URL: ["WP2C_REST_IT_URL"],
    DB_URL: ["WP2C_REST_IT_DATABASE_URL"],
    SERVICE_ROLE_KEY: ["WP2C_REST_IT_SERVICE_KEY"],
    ANON_KEY: ["WP2C_REST_IT_ANON_KEY"],
  },
  operator: {
    required: ["OPERATOR_MFA_REQUIRED"],
    API_URL: ["OPERATOR_MFA_API_URL"],
    DB_URL: ["OPERATOR_MFA_DB_URL"],
    MAILPIT_URL: ["OPERATOR_MFA_MAIL_URL"],
    ANON_KEY: ["OPERATOR_MFA_ANON_KEY"],
    SERVICE_ROLE_KEY: ["OPERATOR_MFA_SERVICE_KEY"],
  },
  signIn: {
    required: ["N4_SIGN_IN_IT_REQUIRED"],
    API_URL: ["N4_SIGN_IN_IT_URL"],
    DB_URL: ["N4_SIGN_IN_IT_DATABASE_URL"],
    MAILPIT_URL: ["N4_SIGN_IN_IT_MAIL_URL"],
    ANON_KEY: ["N4_SIGN_IN_IT_ANON_KEY"],
    SERVICE_ROLE_KEY: ["N4_SIGN_IN_IT_SERVICE_KEY"],
  },
};

export function suiteEnvironment(profile, status) {
  const bindings = profiles[profile];
  if (!Object.hasOwn(profiles, profile))
    throw new Error(`Unknown local stack profile: ${profile}`);
  return Object.fromEntries(
    Object.entries(bindings).flatMap(([key, names]) =>
      names.map((name) => [name, sources[key](status)]),
    ),
  );
}

const profileName = z.enum(Object.keys(profiles));
const fixtureConfig = z.strictObject({
  postgrest: profileName.optional(),
  localstack: profileName.optional(),
  files: z.record(z.string(), profileName).optional(),
});

const separatelyVerified = new Set([
  "issue-2269/donations-embed.postgrest.acceptance.test.ts",
  "issue-2675/operator-mfa.localstack.test.ts",
]);

export function discoverSuites(root = ROOT) {
  const selected = new Map();
  const relativeFiles = globSync(
    ["**/*.postgrest.acceptance.test.ts", "**/*.localstack.test.ts"],
    { cwd: root },
  )
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => !separatelyVerified.has(f));
  const configs = new Map();
  for (const configFile of globSync("**/local-stack.json", { cwd: root })) {
    const folder = path.dirname(configFile).split(path.sep).join("/");
    let config;
    try {
      config = fixtureConfig.parse(
        JSON.parse(readFileSync(path.join(root, configFile), "utf8")),
      );
    } catch (error) {
      throw new Error(`Invalid suite fixture in ${configFile}`, {
        cause: error,
      });
    }
    configs.set(folder, config);
    for (const file of Object.keys(config.files ?? {})) {
      if (
        path.basename(file) !== file ||
        !/\.(?:postgrest\.acceptance|realstack\.acceptance|localstack)\.test\.ts$/.test(
          file,
        ) ||
        !existsSync(path.join(root, folder, file))
      )
        throw new Error(`Invalid local stack file in ${configFile}: ${file}`);
      if (file.endsWith(".realstack.acceptance.test.ts"))
        relativeFiles.push(`${folder}/${file}`);
    }
  }
  for (const file of relativeFiles.sort()) {
    const config = configs.get(path.posix.dirname(file));
    const kind = file.endsWith(".localstack.test.ts")
      ? "localstack"
      : "postgrest";
    const profile =
      config?.files?.[path.posix.basename(file)] ?? config?.[kind];
    if (!profile || !Object.hasOwn(profiles, profile))
      throw new Error(`${file}: declare its fixture in local-stack.json`);
    selected.set(path.join(root, file).split(path.sep).join("/"), profile);
  }
  if (!selected.size) throw new Error("No local stack suites found");
  return selected;
}

export function runSuites(suites, status, run) {
  let failed = false;
  const batches = new Map();
  for (const [file, profile] of suites) {
    const group = profile === "signIn" ? profile : file;
    if (!batches.has(group)) batches.set(group, { profile, files: [] });
    batches.get(group).files.push(file);
  }
  for (const { profile, files } of batches.values()) {
    const result = run(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1", ...files],
      {
        env: { ...process.env, ...suiteEnvironment(profile, status) },
        stdio: "inherit",
        shell: false,
        ...(["operator", "signIn"].includes(profile)
          ? { timeout: 600_000 }
          : {}),
      },
    );
    if (result.status !== 0 || result.error) {
      console.error(`Local stack verification failed: ${files.join(", ")}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  const suites = discoverSuites();
  const status = spawnSync(
    process.execPath,
    ["scripts/supabase-cli.mjs", "status", "-o", "env"],
    { encoding: "utf8" },
  );
  if (status.status !== 0)
    throw new Error("Could not read the local Supabase stack status");
  process.exitCode = runSuites(
    suites,
    authMailEnvFromStatus(status.stdout),
    spawnSync,
  );
}
