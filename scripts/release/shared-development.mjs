#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";

import { sweepOutput } from "../cms/lib/sweep-output.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { runCatalogGates } from "./catalog-gates.mjs";
import { queryJson, runPsql } from "./lib/postgres.mjs";
import {
  ReleaseStopError,
  readDatabaseCa,
} from "./lib/release-environment.mjs";
import {
  SHARED_DEVELOPMENT_ENVIRONMENT,
  sharedDevelopmentTarget,
} from "./lib/shared-development.mjs";
import {
  CMS_ROLES,
  CORE_SURFACE_HOSTS_FILE,
  SITE_PRESENTATION_SWEEP,
  assertTarget,
  childEnvironment,
  cmsRolePasswords,
  coreSurfaceHostsFor,
  gates,
  migrate,
  payloadMigrationUrl,
  payloadRuntimeUrl,
  preflight,
  readCoreSurfaceHostsFile,
  readReleaseHealth,
  recordHeads,
  requirePsqlForHostedRelease,
  withDatabaseCaFile,
} from "./release-database.mjs";
import { FINGERPRINT_VERSION, readFingerprint } from "./schema-fingerprint.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const PREFIX = "RELEASE_DEVELOPMENT_";

const ROLE_VARIABLES = Object.freeze({
  cms_owner: `${PREFIX}CMS_OWNER_PASSWORD`,
  cms_runtime: `${PREFIX}CMS_RUNTIME_PASSWORD`,
});

export const SHARED_DEVELOPMENT_STEPS = Object.freeze(["check", "migrate"]);

const NEXT =
  "The shared-development path stopped. It never resets, seeds, deploys or moves the marker; migrations that had already committed stay applied. Do not dispatch the release workflow, whatever the text above says: it serves another database. Fix the cause, run check, then migrate again.";

function stop(message) {
  throw new ReleaseStopError(message);
}

function required(env, name) {
  return (
    env[`${PREFIX}${name}`]?.trim() || stop(`${PREFIX}${name} is not set.`)
  );
}

function readSettings(env, target) {
  const foreign = Object.keys(env).filter(
    (name) => name.startsWith("RELEASE_") && !name.startsWith(PREFIX),
  );

  if (foreign.length > 0) {
    stop(
      `Shared development never runs with another release path's inputs (${foreign.sort().join(", ")}).`,
    );
  }

  const databaseUrl = required(env, "DATABASE_URL");

  const databaseCa = readDatabaseCa(required(env, "DATABASE_SSL_CA"), {
    name: `${PREFIX}DATABASE_SSL_CA`,
  });

  const passwords = Object.fromEntries(
    cmsRolePasswords(env, ROLE_VARIABLES).map(({ role, password }) => [
      role,
      password,
    ]),
  );

  const settings = { ...target, databaseUrl, databaseCa, allowLoopback: false };
  assertTarget(settings);

  return {
    settings: {
      ...settings,
      cmsOwnerDatabaseUrl: payloadMigrationUrl(
        databaseUrl,
        passwords.cms_owner,
      ),
      cmsRuntimeDatabaseUrl: payloadRuntimeUrl(
        databaseUrl,
        passwords.cms_runtime,
      ),
    },
    roleEnvironment: Object.fromEntries(
      Object.entries(CMS_ROLES).map(([role, variable]) => [
        variable,
        passwords[role],
      ]),
    ),
  };
}

function assertOwnHosts(file) {
  const names = (environment) =>
    (coreSurfaceHostsFor({ environment, file }) ?? []).flatMap(
      ({ host, accountZone }) => (accountZone ? [host, accountZone] : [host]),
    );

  const own = names(SHARED_DEVELOPMENT_ENVIRONMENT);
  const production = new Set(names("production"));
  const shared = own.filter((name) => production.has(name));

  if (shared.length > 0) {
    stop(
      `${CORE_SURFACE_HOSTS_FILE} gives shared development production's own names (${shared.join(", ")}); its mailed links would open on production. Nothing was migrated.`,
    );
  }
}

function readReplay(env) {
  const file = required(env, "REPLAY_FINGERPRINT");
  let replay;

  try {
    replay = readFingerprint(file);
  } catch (error) {
    stop(
      `The replay fingerprint cannot be read (${error?.code ?? error.message}). Nothing was migrated.`,
    );
  }

  if (replay.count === 0) {
    stop("The replay fingerprint holds no objects. Nothing was migrated.");
  }

  if (replay.version !== FINGERPRINT_VERSION) {
    stop(
      `The replay fingerprint is of version ${replay.version}; this commit compares version ${FINGERPRINT_VERSION}. Nothing was migrated.`,
    );
  }

  return file;
}

function assertSweepAdmits({ settings, runCommand }) {
  const databaseUrl = settings.cmsRuntimeDatabaseUrl;

  const result = runCommand("bun", [SITE_PRESENTATION_SWEEP], {
    cwd: repoRoot,
    env: childEnvironment({
      PAYLOAD_DATABASE_URI: databaseUrl,
      PAYLOAD_DATABASE_SSL_CA: settings.databaseCa,
      CMS_SWEEP_ENVIRONMENT: settings.environment,
      CMS_SWEEP_PROJECT_REF: settings.projectRef,
      CMS_SWEEP_ALLOW_LOOPBACK: "",
    }),
    input: "[]",
    encoding: "utf-8",
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
  });

  if (result.error || result.status !== 0) {
    const encoded = new URL(databaseUrl).password;
    const said = sweepOutput(result, [decodeURIComponent(encoded), encoded]);
    stop(
      `The Site presentation sweep, which runs after the migrations, refuses this target (${said.at(-1) ?? result.error?.code ?? `exit ${result.status}`}). Nothing was migrated.`,
    );
  }
}

function assertSharedDatabase({ settings, query }) {
  const health = readReleaseHealth({
    databaseUrl: settings.databaseUrl,
    query,
  });

  if (health?.environment !== "shared") {
    stop(
      `Shared development must be marked shared; the database ${health?.environment ? `is marked ${health.environment}` : "has no marker"}. Stop and consult the owner.`,
    );
  }

  const missing = Object.entries(health.heads)
    .filter(([, head]) => !head)
    .map(([ledger]) => ledger);

  if (missing.length > 0) {
    stop(
      `The database has no recorded ${missing.join(" or ")} head. Stop and consult the owner.`,
    );
  }
}

function inspect({ settings, query, log }) {
  assertSharedDatabase({ settings, query });
  const { checks } = preflight({ settings, query, log });
  const ahead = checks.flatMap((check) => check.ahead);

  if (ahead.length > 0) {
    stop(
      `The database holds migrations this commit lacks: ${ahead.join(", ")}. Use a commit that carries them.`,
    );
  }
}

export async function runSharedDevelopmentStep(step, environment, overrides) {
  const env = environment ?? process.env;

  const {
    candidateRef,
    environments,
    surfaceHosts,
    query = queryJson,
    run = runPsql,
    runCommand = spawnSync,
    catalogGates = runCatalogGates,
    requirePsql = requirePsqlForHostedRelease,
    log = console.log,
  } = overrides ?? {};

  if (!SHARED_DEVELOPMENT_STEPS.includes(step)) {
    stop(
      `Unknown step ${step}. Steps: ${SHARED_DEVELOPMENT_STEPS.join(", ")}.`,
    );
  }

  const target = sharedDevelopmentTarget({ candidateRef, environments });
  const { settings: unverified, roleEnvironment } = readSettings(env, target);
  const hosts = surfaceHosts ?? readCoreSurfaceHostsFile();
  assertOwnHosts(hosts);
  const migrating = step === "migrate";

  if (
    migrating &&
    env[`${PREFIX}CONFIRMATION`] !== `migrate ${target.projectRef}`
  ) {
    stop(`Type "migrate ${target.projectRef}" to confirm.`);
  }

  const replayFingerprintFile = migrating ? readReplay(env) : undefined;
  const ca = withDatabaseCaFile(unverified);

  try {
    requirePsql();
    const { settings } = ca;
    assertSweepAdmits({ settings, runCommand });
    inspect({ settings, query, log });

    if (!migrating) {
      log(`Shared development ${settings.projectRef}: migrate may run.`);

      return;
    }

    migrate({
      settings,
      env: roleEnvironment,
      surfaceHosts: hosts,
      query,
      run,
      runCommand,
      log,
      sleep: undefined,
      now: undefined,
    });
    gates({ settings, replayFingerprintFile, query, catalogGates, log });
    recordHeads({ settings, query, run, log });
    assertSharedDatabase({ settings, query });
    log(
      `Shared development ${settings.projectRef} is migrated, gated and recorded, still marked shared. Nothing was deployed.`,
    );
  } catch (error) {
    stop(`${error instanceof Error ? error.message : String(error)} ${NEXT}`);
  } finally {
    ca.remove();
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    await runSharedDevelopmentStep(process.argv[2]);
  } catch (error) {
    console.error(`shared-development: ${error.message}`);
    process.exitCode = 1;
  }
}
