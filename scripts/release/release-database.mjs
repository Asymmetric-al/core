#!/usr/bin/env node
// The database half of the release job (plan 7.4, 7.5; WP1). One environment
// per run. In fixed order: preflight (target identity, environment marker, no
// login with a published password, migration order), migrate (Supabase, the
// Core surface hosts, Payload), gates (catalog gates and the schema
// fingerprint against CI's fresh replay), record-heads. A dispatched run can
// instead set the marker, rebuild a database, set the CMS role passwords, or
// replace the published password of seeded logins.
//
//   node scripts/release/release-database.mjs <step>
//
// Inputs are environment variables (names only; values never print):
//   RELEASE_ENVIRONMENT            production | preview
//   RELEASE_SUPABASE_PROJECT_REF   the project this environment migrates
//   RELEASE_DATABASE_URL           postgres login, session pooler,
//                                  sslmode=verify-full
//   RELEASE_CMS_OWNER_PASSWORD     cms_owner password (Payload migrations log in
//                                  as cms_owner on the same host)
//   RELEASE_CMS_RUNTIME_PASSWORD   cms_runtime password (the password step and the sweep)
//   RELEASE_DATABASE_SSL_CA        the project's CA certificate (PEM); every
//                                  connection to a hosted database verifies
//                                  the pooler against it
//   RELEASE_SEED_LOGIN_PASSWORD    the password every seeded login gets on a
//                                  hosted rebuild, in place of the seed's
//   RELEASE_REPLAY_FINGERPRINT     fingerprint file of CI's fresh replay (gates)
//
// Neither the Supabase CLI nor Payload's migrations inherit a RELEASE_*
// variable, and the Supabase CLI gets the password in PGPASSWORD, never on its
// command line. The job's own psql queries (lib/postgres.mjs) take the
// connection from PG* variables and the values they need from named variables.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  RELEASE_DATABASE_CONTRACT,
  isForwardMarkerChange,
  parseReleaseHealth,
} from "../../packages/api/src/health/release-contract.mjs";
import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import {
  describeSitePresentationProblems,
  judgeSitePresentations,
  readSitePresentationState,
} from "../cms/lib/site-presentation-records.mjs";
import { sweepOutput } from "../cms/lib/sweep-output.mjs";
import { requirePsqlHonoursRequireAuth } from "../lib/psql.mjs";
import { publishedLoginPasswords } from "../lib/published-passwords.mjs";
import {
  checkSeedCounts,
  countSql,
  readSeedExpectations,
} from "../verify/seed-counts.mjs";
import { runCatalogGates } from "./catalog-gates.mjs";
import { assertDatabaseTarget } from "./lib/database-target.mjs";
import { readAppliedMigrations, readSupabaseLedger } from "./lib/ledgers.mjs";
import {
  argon2idVerifier,
  assertLoginPassword,
} from "./lib/login-password.mjs";
import { queryJson, runPsql } from "./lib/postgres.mjs";
import {
  PRODUCTION_CANDIDATE_PROJECT_REF,
  RELEASE_ENVIRONMENTS,
  ReleaseStopError,
  readDatabaseCa,
} from "./lib/release-environment.mjs";
import { assertRolePassword, scramSha256Verifier } from "./lib/scram.mjs";
import {
  checkMigrationOrder,
  listSourceMigrations,
} from "./migration-heads.mjs";
import {
  captureFingerprint,
  diffFingerprints,
  formatFingerprintDiff,
  readFingerprint,
} from "./schema-fingerprint.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");

export {
  RELEASE_ENVIRONMENTS,
  ReleaseStopError,
  readDatabaseCa,
} from "./lib/release-environment.mjs";

export const CMS_ROLES = Object.freeze({
  cms_owner: "RELEASE_CMS_OWNER_PASSWORD",
  cms_runtime: "RELEASE_CMS_RUNTIME_PASSWORD",
});

/**
 * WP1.1's reset rule (scripts/lib/environment-marker.mjs, on its branch until
 * the coordinator joins the two). Loaded when used: without it a rebuild fails
 * closed rather than resetting unchecked.
 */
async function requireDisposableDatabaseShared(options) {
  const { requireDisposableDatabase } =
    await import("../lib/environment-marker.mjs");

  return requireDisposableDatabase(options);
}

function stop(message) {
  throw new ReleaseStopError(message);
}

function stripQueryPassword(url) {
  if (!url.searchParams.has("password")) {
    return;
  }

  let password;
  url.search = url.search
    .slice(1)
    .split("&")
    .filter((pair) => {
      const separator = pair.indexOf("=");

      if (decodeURIComponent(pair.slice(0, separator)) !== "password") {
        return true;
      }

      password = decodeURIComponent(pair.slice(separator + 1));

      return false;
    })
    .join("&");

  return password;
}

/**
 * The same connection with another login: on the session pooler the user is
 * `<role>.<project ref>`, on the direct host it is the role itself.
 */
export function roleDatabaseUrl(databaseUrl, role, password) {
  const url = new URL(databaseUrl);
  stripQueryPassword(url);
  const user = decodeURIComponent(url.username);
  const suffix = user.includes(".") ? user.slice(user.indexOf(".")) : "";
  url.username = encodeURIComponent(`${role}${suffix}`);
  url.password = encodeURIComponent(password);

  return url.toString();
}

/**
 * Payload's cms_owner connection. node-postgres reads `sslmode=require` as
 * full verification against Node's own CA store, which does not hold
 * Supabase's CA, so an encrypted connection is verified against the project's
 * CA instead: `sslmode=verify-full`, with the CA in PAYLOAD_DATABASE_SSL_CA.
 */
export function payloadMigrationUrl(databaseUrl, ownerPassword) {
  const url = new URL(roleDatabaseUrl(databaseUrl, "cms_owner", ownerPassword));

  if (url.searchParams.has("sslmode")) {
    url.searchParams.set("sslmode", "verify-full");
  }

  return url.toString();
}

export function payloadRuntimeUrl(databaseUrl, runtimePassword) {
  const url = new URL(
    roleDatabaseUrl(databaseUrl, "cms_runtime", runtimePassword),
  );

  if (url.searchParams.has("sslmode")) {
    url.searchParams.set("sslmode", "verify-full");
  }

  return url.toString();
}

export function readReleaseSettings(env = process.env) {
  const environment = env.RELEASE_ENVIRONMENT?.trim();
  const policy = RELEASE_ENVIRONMENTS[environment];

  if (!policy) {
    stop("RELEASE_ENVIRONMENT must be production or preview.");
  }

  const databaseUrl = env.RELEASE_DATABASE_URL?.trim();

  if (!databaseUrl) {
    stop("RELEASE_DATABASE_URL is not set.");
  }

  const ownerPassword = env.RELEASE_CMS_OWNER_PASSWORD;
  const runtimePassword = env.RELEASE_CMS_RUNTIME_PASSWORD;

  return {
    environment,
    policy,
    projectRef: env.RELEASE_SUPABASE_PROJECT_REF?.trim(),
    databaseUrl,
    // Payload migrates as cms_owner on the same host (plan 7.2), so the job
    // holds one connection string and the two CMS role passwords.
    cmsOwnerDatabaseUrl: ownerPassword
      ? payloadMigrationUrl(databaseUrl, ownerPassword)
      : undefined,
    cmsRuntimeDatabaseUrl: runtimePassword
      ? payloadRuntimeUrl(databaseUrl, runtimePassword)
      : undefined,
    databaseCa: env.RELEASE_DATABASE_SSL_CA?.trim() || undefined,
    // Tests run the scripts against a loopback database; a hosted target is
    // never loopback, so this cannot widen what a release touches.
    allowLoopback: env.RELEASE_ALLOW_LOOPBACK_DATABASE === "1",
  };
}

/**
 * Review L6: every connection the job opens to a hosted database verifies the
 * server's certificate and its host name against the project's CA. The CA is
 * written from RELEASE_DATABASE_SSL_CA to a file only the job can read, and
 * the address names it as `sslrootcert`, which the job's own psql
 * (lib/postgres.mjs), the reset guard (scripts/lib/psql.mjs) and the Supabase
 * CLI (its TypeScript connection layer on node-postgres, checked on 2.121.0)
 * all read; with sslmode=verify-full, which the target check requires, each
 * verifies the chain to that CA and the host name. Payload gets the same CA as PAYLOAD_DATABASE_SSL_CA
 * (payloadMigrate). The rest of the address is left as it was, byte for byte.
 * A loopback address is left alone. `remove` deletes the file.
 */
export function withDatabaseCaFile(
  settings,
  { tempRoot = process.env.RUNNER_TEMP || os.tmpdir(), now = new Date() } = {},
) {
  const unchanged = { settings, remove: () => undefined };
  let url;

  try {
    url = new URL(settings.databaseUrl);
  } catch {
    return unchanged; // assertTarget refuses it, with its own words.
  }

  if (isLoopbackDatabaseUrl(settings.databaseUrl)) {
    return unchanged;
  }

  if (url.searchParams.has("sslrootcert")) {
    stop(
      "RELEASE_DATABASE_URL names its own CA file (sslrootcert). Leave it out: the job verifies every connection against RELEASE_DATABASE_SSL_CA.",
    );
  }

  if (!settings.databaseCa) {
    stop(
      "RELEASE_DATABASE_SSL_CA is not set. A hosted release verifies the database's certificate and host name against the project's CA: set it to the PEM of the CA certificate in the project's Database settings.",
    );
  }

  const ca = readDatabaseCa(settings.databaseCa, { now });
  const dir = mkdtempSync(path.join(tempRoot, "release-ca-"));
  const file = path.join(dir, "root.crt");
  writeFileSync(file, ca, { mode: 0o600 });
  const separator = settings.databaseUrl.includes("?") ? "&" : "?";

  return {
    settings: {
      ...settings,
      databaseCa: ca,
      databaseUrl: `${settings.databaseUrl}${separator}sslrootcert=${encodeURIComponent(file)}`,
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * The environment a child process gets: this process's, without any
 * RELEASE_* variable (the job's connection string and passwords) and without
 * any ambient PG* setting, then `extra`.
 */
export function childEnvironment(extra = {}, base = process.env) {
  return {
    ...Object.fromEntries(
      Object.entries(base).filter(
        ([key]) => !key.startsWith("RELEASE_") && !key.startsWith("PG"),
      ),
    ),
    ...extra,
  };
}

/** A connection string without its password, and the password. */
export function splitPassword(databaseUrl) {
  const url = new URL(databaseUrl);
  const password = stripQueryPassword(url) ?? decodeURIComponent(url.password);
  url.password = "";

  return { url: url.toString(), password };
}

export function assertTarget(
  settings,
  role = "postgres",
  databaseUrl = settings.databaseUrl,
) {
  try {
    assertDatabaseTarget({
      databaseUrl,
      projectRef: settings.projectRef,
      role,
      forbiddenRefs: settings.policy.forbiddenRefs,
      allowLoopback: settings.allowLoopback,
    });
  } catch (error) {
    stop(error.message);
  }
}

const HEALTH_EXISTS_SQL = `SELECT json_build_object('exists',
  to_regprocedure('${RELEASE_DATABASE_CONTRACT.healthFunction}()') IS NOT NULL)::text;`;

const HEALTH_SQL = `SELECT ${RELEASE_DATABASE_CONTRACT.healthFunction}()::text;`;

/**
 * Explicit global and public-schema defaults that grant client roles access
 * to new objects, either directly or through PUBLIC (grantee OID zero).
 */
const PUBLIC_DEFAULTS_OPEN = `EXISTS (
  SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) AS a
  WHERE d.defaclrole = 'postgres'::regrole
    AND d.defaclnamespace IN (0, 'public'::regnamespace)
    AND (a.grantee = 0 OR a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated'))))`;

const DEFAULTS_OPEN_SQL = `SELECT json_build_object('open', ${PUBLIC_DEFAULTS_OPEN})::text;`;

/**
 * After a failed reset: the marker and those defaults in one query. The
 * marker is read through query_to_xml, so a reset that dropped the platform
 * schema reads as no marker rather than as an error.
 */
const AFTER_FAILED_RESET_SQL = `SELECT json_build_object(
  'marker', CASE WHEN to_regclass('platform.environment') IS NULL THEN NULL
    ELSE (xpath('//kind/text()', query_to_xml('SELECT kind FROM platform.environment', false, false, '')))[1]::text END,
  'open', ${PUBLIC_DEFAULTS_OPEN}
)::text;`;

/** The marker and recorded heads, or null when the database predates WP1. */
export function readReleaseHealth({ databaseUrl, query = queryJson }) {
  const { exists } = query({
    databaseUrl,
    sql: HEALTH_EXISTS_SQL,
    label: "find release health",
  });

  if (!exists) {
    return null;
  }

  return parseReleaseHealth(
    query({ databaseUrl, sql: HEALTH_SQL, label: "read release health" }),
  );
}

/** Checks both ledgers against source. Stops on any out-of-order migration. */
export function checkLedgers({
  databaseUrl,
  root = repoRoot,
  query = queryJson,
}) {
  const applied = readAppliedMigrations({ databaseUrl, query });

  if (applied.payloadDevMarker) {
    stop(
      "cms.payload_migrations holds a schema-push marker (batch -1, 'dev'); the CMS schema was changed outside migrations.",
    );
  }

  const source = listSourceMigrations({ root });

  const checks = ["supabase", "payload"].map((ledger) =>
    checkMigrationOrder({
      ledger,
      source: source[ledger],
      applied: applied[ledger],
    }),
  );

  const failed = checks.filter((check) => !check.ok);

  if (failed.length > 0) {
    stop(
      `Migration order check failed; nothing was migrated or deployed. ${failed.map((check) => check.reason).join("; ")}`,
    );
  }

  return { applied, checks };
}

export const CORE_SURFACE_HOSTS_FILE =
  "scripts/release/core-surface-hosts.json";

export const REQUIRED_CORE_SURFACES = Object.freeze([
  "donor_account",
  "missionary",
  "staff",
]);

const ACCOUNT_ZONE_KEY = "donor_account_zone";

export const ACCOUNT_ZONE_SUFFIXES = Object.freeze([
  "asymmetric.al",
  "asymmetrical.org",
]);

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const MAX_HOST_LENGTH = 253;
const MAX_ACCOUNT_ZONE_LENGTH = MAX_HOST_LENGTH - 64;

const CORE_SURFACE_HOSTS_EXISTS_SQL = `SELECT json_build_object(
  'exists', to_regclass('private.core_surface_hosts') IS NOT NULL
)::text;`;

const CORE_SURFACE_HOSTS_ROWS_SQL = `SELECT json_build_object(
  'rows', coalesce(
    json_agg(json_build_object('surface', surface, 'host', host, 'account_zone', account_zone) ORDER BY surface),
    '[]'::json
  )
)::text FROM private.core_surface_hosts;`;

const KEEP_ZONE_OF_DONOR_LOGINS_SQL = `DO $zone$
DECLARE
  v_bound bigint := 0;
BEGIN
  PERFORM 1 FROM private.core_surface_hosts
    WHERE surface = 'donor_account' FOR UPDATE;
  IF to_regclass('private.donor_logins') IS NOT NULL THEN
    SELECT count(*) INTO v_bound
      FROM private.donor_logins WHERE user_id IS NOT NULL;
  END IF;
  IF v_bound > 0 THEN
    RAISE EXCEPTION 'donor_logins_bound %', v_bound;
  END IF;
END $zone$;`;

const DONOR_LOGINS_BOUND = /donor_logins_bound (\d+)/;

const CORE_SURFACE_HOSTS_STEP =
  'docs/ops/release-job.md, "The Core surface hosts"';

const CORE_SURFACE_HOSTS_READ_SQL =
  "SELECT surface, host, account_zone FROM private.core_surface_hosts ORDER BY surface;";

const CORE_SURFACE_HOSTS_NEXT = `This release stopped after the Supabase migrations, before the CMS role passwords, Payload's migrations, the gates, the heads and the deployment, so nothing was deployed. Fix the cause, then start a fresh dispatch of the release workflow from branch production (operation release) rather than GitHub's Re-run; the write is idempotent (${CORE_SURFACE_HOSTS_STEP}).`;

export function readCoreSurfaceHostsFile(root = repoRoot) {
  try {
    return JSON.parse(
      readFileSync(path.join(root, CORE_SURFACE_HOSTS_FILE), "utf-8"),
    );
  } catch (error) {
    stop(
      `${CORE_SURFACE_HOSTS_FILE} cannot be read (${error instanceof SyntaxError ? "not JSON" : (error?.code ?? "error")}); nothing was migrated or deployed.`,
    );
  }
}

export function coreSurfaceHostProblem(host, marker) {
  if (typeof host !== "string" || host.trim() === "") {
    return "host is empty";
  }

  const trimmed = host.trim();
  const hosted = marker === "shared" || marker === "production";

  if (!hosted) {
    return null;
  }

  if (/^http:\/\//i.test(trimmed)) {
    return `host "${trimmed}" uses non-HTTPS http:// on ${marker}`;
  }

  if (
    /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) &&
    !/^https:\/\//i.test(trimmed)
  ) {
    return `host "${trimmed}" uses an unsupported scheme on ${marker}`;
  }

  let parsed;

  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch {
    return `host "${trimmed}" is not a valid HTTPS host on ${marker}`;
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return `host "${trimmed}" must be a bare HTTPS hostname on ${marker}`;
  }

  const bareHost = parsed.hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");

  if (
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost === "::1" ||
    bareHost === "0.0.0.0" ||
    bareHost.startsWith("127.")
  ) {
    return `host "${trimmed}" is a loopback address, which is forbidden on ${marker}`;
  }

  if (parsed.port !== "") {
    return `host "${trimmed}" must not include a port on ${marker}`;
  }

  if (!bareHost.includes(".")) {
    return `host "${trimmed}" must be a fully-qualified domain name on ${marker}`;
  }

  return null;
}

function dnsHostProblem(host, maxLength) {
  return (
    coreSurfaceHostProblem(host, "production") ??
    (host.length <= maxLength &&
    host.split(".").every((label) => DNS_LABEL.test(label))
      ? null
      : `host "${host}" must be a lower-case DNS name of up to ${maxLength} characters with labels of 1 to 63 letters, digits or interior hyphens`)
  );
}

function accountZoneProblem(zone, hosts) {
  const problem = dnsHostProblem(zone, MAX_ACCOUNT_ZONE_LENGTH);

  if (problem !== null) {
    return problem;
  }

  if (!ACCOUNT_ZONE_SUFFIXES.some((suffix) => zone.endsWith(`.${suffix}`))) {
    return `host "${zone}" must end in ${ACCOUNT_ZONE_SUFFIXES.map((suffix) => `.${suffix}`).join(" or ")}: the donor app serves organizations' addresses below no other name`;
  }

  const inside = hosts.find(
    ({ surface, host }) =>
      host.endsWith(`.${zone}`) ||
      (host === zone && surface !== "donor_account"),
  );

  return inside
    ? `host "${zone}" must not contain the ${inside.surface} host ${inside.host}; only the donor_account host itself may be the zone`
    : null;
}

export function coreSurfaceHostsFor({ environment, file }) {
  const entry =
    file !== null &&
    typeof file === "object" &&
    !Array.isArray(file) &&
    Object.hasOwn(file, environment)
      ? file[environment]
      : undefined;

  if (entry === undefined) {
    stop(
      `${CORE_SURFACE_HOSTS_FILE} names no Core surface hosts for the ${environment} release. Add its reviewed entry (${REQUIRED_CORE_SURFACES.join(", ")}) and release again; nothing was migrated or deployed.`,
    );
  }

  if (environment === "preview" && entry === "no-core-surface-hosts") {
    return null;
  }

  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    stop(
      `${CORE_SURFACE_HOSTS_FILE}: the ${environment} entry is not a map of surface to host; nothing was migrated or deployed.`,
    );
  }

  const problems = Object.keys(entry)
    .filter(
      (surface) =>
        surface !== ACCOUNT_ZONE_KEY &&
        !REQUIRED_CORE_SURFACES.includes(surface),
    )
    .map((surface) => `unexpected surface "${surface}"`);

  const hosts = [];

  for (const surface of REQUIRED_CORE_SURFACES) {
    if (!Object.hasOwn(entry, surface)) {
      problems.push(`missing surface ${surface}`);
      continue;
    }

    const host = entry[surface];

    const problem = dnsHostProblem(host, MAX_HOST_LENGTH);

    if (problem === null) {
      hosts.push({ surface, host });
    } else {
      problems.push(`surface ${surface}: ${problem}`);
    }
  }

  if (Object.hasOwn(entry, ACCOUNT_ZONE_KEY)) {
    const zone = entry[ACCOUNT_ZONE_KEY];
    const problem = accountZoneProblem(zone, hosts);
    const donor = hosts.find(({ surface }) => surface === "donor_account");

    if (problem !== null) {
      problems.push(`${ACCOUNT_ZONE_KEY}: ${problem}`);
    } else if (donor) {
      donor.accountZone = zone;
    }
  }

  if (problems.length > 0) {
    stop(
      `${CORE_SURFACE_HOSTS_FILE} has no complete, valid entry for the ${environment} release (${problems.join("; ")}); nothing was migrated or deployed.`,
    );
  }

  return Object.freeze(hosts.map((pair) => Object.freeze(pair)));
}

function readCoreSurfaceHostRows({ databaseUrl, query }) {
  const tableState = query({
    databaseUrl,
    sql: CORE_SURFACE_HOSTS_EXISTS_SQL,
    label: "check whether private.core_surface_hosts exists",
  });

  if (!tableState?.exists) {
    return null;
  }

  const state = query({
    databaseUrl,
    sql: CORE_SURFACE_HOSTS_ROWS_SQL,
    label: "read private.core_surface_hosts",
  });

  return Array.isArray(state?.rows) ? state.rows : [];
}

function absentAfterMigrations() {
  stop(
    `private.core_surface_hosts does not exist after the migrations: its migration, 20261212010100, has not run on this database. ${CORE_SURFACE_HOSTS_NEXT}`,
  );
}

export function checkCoreSurfaceHosts({
  databaseUrl,
  expected,
  environment,
  query = queryJson,
  log = console.log,
}) {
  const rows = readCoreSurfaceHostRows({ databaseUrl, query });

  if (rows === null) {
    absentAfterMigrations();
  }

  const found = new Map();
  const problems = [];

  for (const row of rows) {
    const surface = typeof row?.surface === "string" ? row.surface : "";

    if (!expected.some((pair) => pair.surface === surface)) {
      problems.push(
        `unexpected row for surface "${surface || "(empty)"}" (${row?.host})`,
      );
    } else if (found.has(surface)) {
      problems.push(`more than one row for surface ${surface}`);
    } else {
      found.set(surface, row);
    }
  }

  for (const { surface, host, accountZone = null } of expected) {
    if (!found.has(surface)) {
      problems.push(`${surface}: expected ${host}, found no row`);
      continue;
    }

    const row = found.get(surface);
    const zone = row?.account_zone ?? null;

    if (row?.host !== host) {
      problems.push(`${surface}: expected ${host}, found ${row?.host}`);
    }

    if (zone !== accountZone) {
      problems.push(
        `${surface}: expected ${accountZone === null ? "no account zone" : `the account zone ${accountZone}`}, found ${zone ?? "none"}`,
      );
    }
  }

  if (problems.length > 0) {
    stop(
      `private.core_surface_hosts did not read back as written (${problems.join("; ")}). ${CORE_SURFACE_HOSTS_NEXT}`,
    );
  }

  log(
    `Core surface hosts: verified ${expected.map(({ surface, host, accountZone }) => `${surface} ${host}${accountZone ? ` with the account zone ${accountZone}` : ""}`).join(", ")} for the ${environment} release.`,
  );

  return rows;
}

function stopForDonorLogins({ bound, zone, environment }) {
  const accounts =
    bound === 1
      ? "1 donor account has a login of its own, and its donor"
      : `${bound} donor accounts have a login of their own, and their donors`;

  stop(
    `This release would take the donor account zone ${zone} away, but ${accounts} could not sign in without it. Nothing was written to private.core_surface_hosts. Name ${ACCOUNT_ZONE_KEY} for ${environment} in ${CORE_SURFACE_HOSTS_FILE} again, and keep DONOR_ACCOUNT_ZONE on the donor app (docs/ops/environments.md, 5.11). ${CORE_SURFACE_HOSTS_NEXT}`,
  );
}

export function writeCoreSurfaceHosts({
  settings,
  hosts,
  query = queryJson,
  run = runPsql,
  log = console.log,
}) {
  assertTarget(settings);

  if (
    hosts.length !== REQUIRED_CORE_SURFACES.length ||
    !REQUIRED_CORE_SURFACES.every((surface) =>
      hosts.some((pair) => pair.surface === surface),
    )
  ) {
    stop(
      `The Core surface hosts must name each of ${REQUIRED_CORE_SURFACES.join(", ")} once; nothing was written.`,
    );
  }

  const before = readCoreSurfaceHostRows({
    databaseUrl: settings.databaseUrl,
    query,
  });

  if (before === null) {
    absentAfterMigrations();
  }

  const current = new Map(before.map((row) => [row?.surface, row?.host]));

  const accountZone =
    hosts.find(({ surface }) => surface === "donor_account")?.accountZone ??
    null;

  const oldZone =
    before.find((row) => row?.surface === "donor_account")?.account_zone ??
    null;

  const takesZoneAway = oldZone !== null && accountZone === null;

  const moves = hosts.flatMap(({ surface, host }) => {
    const old = current.get(surface);

    return typeof old === "string" && old !== host
      ? [{ surface, old, host }]
      : [];
  });

  for (const { surface, old, host } of moves) {
    log(
      `Core surface host ${surface}: a move from ${old} to ${host} is planned; nothing is written yet.`,
    );
  }

  const readTheMapping =
    moves.length === 0
      ? ""
      : `The planned ${moves.length === 1 ? "move" : "moves"} (${moves.map(({ surface, old, host }) => `${surface} from ${old} to ${host}`).join("; ")}) may or may not be live: read the mapping with "${CORE_SURFACE_HOSTS_READ_SQL}" before acting on ${moves.length === 1 ? "it" : "them"}. `;

  const variables = Object.fromEntries(
    hosts.map(({ surface, host }) => [
      `RELEASE_CORE_HOST_${surface.toUpperCase()}`,
      host,
    ]),
  );

  if (accountZone !== null) {
    variables.RELEASE_CORE_ACCOUNT_ZONE = accountZone;
  }

  try {
    run({
      databaseUrl: settings.databaseUrl,
      label: "write the Core surface hosts",
      variables,
      sql: `${hosts.map(({ surface }) => `\\getenv ${surface} RELEASE_CORE_HOST_${surface.toUpperCase()}`).join("\n")}${accountZone === null ? "" : "\n\\getenv account_zone RELEASE_CORE_ACCOUNT_ZONE"}
BEGIN;
SET LOCAL lock_timeout = '5s';${takesZoneAway ? `\n${KEEP_ZONE_OF_DONOR_LOGINS_SQL}` : ""}
INSERT INTO private.core_surface_hosts AS h (surface, host, account_zone)
VALUES ${hosts.map(({ surface }) => `('${surface}', :'${surface}', ${surface === "donor_account" && accountZone !== null ? ":'account_zone'" : "NULL"})`).join(", ")}
ON CONFLICT (surface) DO UPDATE SET host = excluded.host, account_zone = excluded.account_zone
  WHERE (h.host, h.account_zone) IS DISTINCT FROM (excluded.host, excluded.account_zone);
COMMIT;`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const bound = DONOR_LOGINS_BOUND.exec(message)?.[1];

    if (bound !== undefined) {
      stopForDonorLogins({
        bound: Number(bound),
        zone: oldZone,
        environment: settings.environment,
      });
    }

    stop(
      `Could not write the Core surface hosts: ${message} ${moves.length === 0 ? "" : `Whether the write committed is not known here. ${readTheMapping}`}${CORE_SURFACE_HOSTS_NEXT}`,
    );
  }

  let rows;

  try {
    rows = checkCoreSurfaceHosts({
      databaseUrl: settings.databaseUrl,
      expected: hosts,
      environment: settings.environment,
      query,
      log,
    });
  } catch (error) {
    if (error instanceof ReleaseStopError) {
      throw error;
    }

    stop(
      `The Core surface hosts write finished, but its read-back failed: ${error instanceof Error ? error.message : String(error)} The write may already be live and is unverified. ${readTheMapping}${CORE_SURFACE_HOSTS_NEXT}`,
    );
  }

  for (const { surface, old, host } of moves) {
    log(
      `Core surface host ${surface} moved from ${old} to ${host}: every link, landing and pending invitation issued on ${old} stops working; issue each invitation pending on ${old} again, whatever its delivery status (${CORE_SURFACE_HOSTS_STEP}).`,
    );
  }

  if (oldZone !== null && oldZone !== accountZone) {
    log(
      `Donor account zone taken out: links issued below ${oldZone} stop working (${CORE_SURFACE_HOSTS_STEP}).`,
    );
  }

  if (accountZone !== null && oldZone !== accountZone) {
    log(
      `Donor account zone written: new donor links lead below ${accountZone}, and those issued before on the shared address work until they expire (${CORE_SURFACE_HOSTS_STEP}).`,
    );
  }

  return rows;
}

export const SITE_PRESENTATION_REPAIR =
  'docs/ops/release-job.md, "If the Site presentation check stops a release"';

export function checkSitePresentations({
  databaseUrl,
  query = queryJson,
  log = console.log,
}) {
  const state = readSitePresentationState({ databaseUrl, query });

  if (!state.presentationsTable) {
    log("cms.site_presentations does not exist yet; no presentation to check.");

    return state;
  }

  const judged = judgeSitePresentations(state);
  const problems = judged.orphans.length + judged.mismatches.length;

  if (problems > 0) {
    stop(
      `${problems} Site presentation(s) do not match Core: ${describeSitePresentationProblems(judged)}. Nothing was migrated or deployed. Repair each as ${SITE_PRESENTATION_REPAIR} says, then release again.`,
    );
  }

  log(
    `Site presentations: ${state.presentations.length} presentation(s), ${judged.missing.length} of ${state.sites.length} Site(s) without one.`,
  );

  return state;
}

/**
 * When the step tries each login after it has set a password, in seconds
 * after the change. The shared pooler (Supavisor) caches a role's credentials
 * for a while, so a login right after `ALTER ROLE ... PASSWORD` can be refused
 * although the new password is right; a new login attempt is what makes the
 * pooler fetch the new one (Supabase, "Supavisor error: password
 * authentication failed after rotating database password"). On the preview
 * project the pooler refused the first login after a change and accepted one
 * about 80 seconds later (WP1.6 report). So the last attempt comes after 90
 * seconds. Supavisor v2.10.1 (commit 83ca93e1f463f37ff7882aaa87f810a0de5ef9cc,
 * its newest tag on 18 November 2026) blocks a project's client address for
 * 120 seconds after 10 refused logins in 150 seconds
 * (`lib/supavisor/circuit_breaker.ex`, `:auth_error`). Supabase does not
 * publish which version its pooler runs, so for hosted these figures are an
 * estimate. With the first login before the change, one role costs at most
 * four refusals and the two roles of one run at most eight.
 */
export const ROLE_LOGIN_VERIFICATION = Object.freeze({
  attemptsAtSeconds: Object.freeze([0, 30, 90]),
});

/**
 * Whether a refused login of `role` means its secret is not a usable password
 * of that role ("password") or something else ("other"). Two forms only, as
 * Supavisor v2.10.1 (commit 83ca93e1f463f37ff7882aaa87f810a0de5ef9cc) words
 * them:
 *
 * - `password authentication failed for user "<role>"` (SQLSTATE 28P01): a
 *   wrong password (`lib/supavisor/errors/wrong_password_error.ex`), or one
 *   changed since the pooler cached the role's salt
 *   (`lib/supavisor/errors/password_changed_error.ex`, which keeps Postgres's
 *   own wording). Postgres says the same.
 * - `(EAUTHQUERY) unsupported or invalid secret format`: the stored secret is
 *   neither a SCRAM verifier nor MD5, as for a role made without a password
 *   (`lib/supavisor/auth_query.ex`, `parse_secret/2`).
 *
 * Both seen word for word on the preview project's pooler on 18 November
 * 2026 (review K4; report, section 19), naming the bare role, not
 * `<role>.<ref>`: `FATAL:  password authentication failed for user
 * "cms_owner"` at 17:00:02 UTC for a wrong password, and `FATAL:  (EAUTHQUERY)
 * unsupported or invalid secret format` (SQLSTATE XX000) at 17:01:07 UTC for
 * a login role with no password.
 *
 * Every other refusal is "other", other EAUTHQUERY reasons included: a failed
 * or timed-out auth query, an unknown user, an MD5 secret. So is a refusal
 * naming another user, and so are no route, TLS, the role's connection limit
 * and the pooler's circuit breaker.
 */
export function classifyLoginRefusal(message, role) {
  const text = String(message ?? "");

  if (text.includes(`password authentication failed for user "${role}"`)) {
    return "password";
  }

  if (text.includes("(EAUTHQUERY) unsupported or invalid secret format")) {
    return "password";
  }

  return "other";
}

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/** One login as `role` with `password`; refusals come back, never thrown. */
function tryRoleLogin({ settings, role, password, query }) {
  let who;

  try {
    who = query({
      databaseUrl: roleDatabaseUrl(settings.databaseUrl, role, password),
      label: `log in as ${role}`,
      sql: "SELECT json_build_object('user', current_user)::text;",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return { ok: false, kind: classifyLoginRefusal(message, role), message };
  }

  if (who?.user !== role) {
    stop(`Logging in as ${role} did not yield that role.`);
  }

  return { ok: true };
}

export function cmsRolePasswords(env, roleVariables = CMS_ROLES) {
  const names = Object.keys(roleVariables);

  if (
    names.length !== 2 ||
    names.some((name) => !/^[a-z_][a-z0-9_]{0,62}$/.test(name))
  ) {
    stop("The CMS roles must be two plain role names.");
  }

  const passwords = Object.entries(roleVariables).map(([role, variable]) => {
    try {
      assertRolePassword(env[variable], variable);
    } catch (error) {
      stop(error.message);
    }

    return { role, password: env[variable] };
  });

  if (passwords[0].password === passwords[1].password) {
    stop(`${names.join(" and ")} must have different passwords.`);
  }

  return passwords;
}

/**
 * Makes the two CMS login roles' passwords those of the job's secrets (plan
 * 7.5, 8.5). Each role first logs in with its secret: when that works the
 * password is already right and nothing changes, so the pooler has nothing
 * stale to hold. Only a login refused for the password (a rotation, a restore
 * from backup, a role just made) sets it, from a SCRAM verifier computed here,
 * and then the step logs in again within ROLE_LOGIN_VERIFICATION's bound. A
 * login refused for any other reason leaves that role's password unchanged
 * and stops the step. An earlier role may already have its new password.
 * No password or verifier reaches an argument list, a log line or an error.
 */
export function setCmsRolePasswords({
  settings,
  env = process.env,
  roles: roleVariables = /** @type {Readonly<Record<string, string>>} */ (
    CMS_ROLES
  ),
  query = queryJson,
  run = runPsql,
  log = console.log,
  sleep = sleepSync,
  now = Date.now,
  // What the run skipped, and what to run next, when a password was set but
  // never verified (review H4). The default suits the dispatched
  // set-cms-role-passwords operation; migrate and the rebuilds say their own.
  next = "Wait two minutes, then dispatch set-cms-role-passwords again; a password that then logs in is left alone.",
  // The same for a refusal the step does not recognise, before it changed
  // anything (review K3).
  nextUnchanged = "Fix what the refusal names, then dispatch set-cms-role-passwords again; for the pooler's circuit breaker, wait two minutes first.",
}) {
  assertTarget(settings);
  const names = Object.keys(roleVariables);
  const passwords = cmsRolePasswords(env, roleVariables);

  const roles = query({
    databaseUrl: settings.databaseUrl,
    label: "find CMS roles",
    sql: `SELECT coalesce(json_agg(rolname ORDER BY rolname), '[]'::json)::text
          FROM pg_roles WHERE rolname IN (${names.map((name) => `'${name}'`).join(", ")}) AND rolcanlogin;`,
  });

  for (const { role } of passwords) {
    if (!roles.includes(role)) {
      stop(
        `Login role ${role} does not exist; the CMS role migration has not run.`,
      );
    }
  }

  const { attemptsAtSeconds } = ROLE_LOGIN_VERIFICATION;
  const boundSeconds = attemptsAtSeconds.at(-1);
  const outcomes = [];

  for (const { role, password } of passwords) {
    const first = tryRoleLogin({ settings, role, password, query });

    if (first.ok) {
      log(`The ${role} password already logs in; nothing changed.`);
      outcomes.push({ role, changed: false });
      continue;
    }

    if (first.kind !== "password") {
      const changed = outcomes
        .values()
        .filter((outcome) => outcome.changed)
        .map((outcome) => outcome.role)
        .toArray();

      const earlier = changed.length
        ? ` The password for ${changed.join(", ")} was already changed and verified.`
        : "";

      stop(
        `Logging in as ${role} was refused for a reason other than its password, so its password was not changed: ${first.message}${earlier} ${nextUnchanged}`,
      );
    }

    run({
      databaseUrl: settings.databaseUrl,
      label: `set ${role} password`,
      variables: { RELEASE_ROLE_VERIFIER: scramSha256Verifier(password) },
      sql: `\\getenv verifier RELEASE_ROLE_VERIFIER
ALTER ROLE ${role} WITH PASSWORD :'verifier';`,
    });
    const changedAt = now();
    let attempts = 0;
    let last = first;

    for (const seconds of attemptsAtSeconds) {
      const wait = changedAt + seconds * 1000 - now();

      if (wait > 0) {
        sleep(wait);
      }

      attempts += 1;
      last = tryRoleLogin({ settings, role, password, query });

      if (last.ok) {
        break;
      }

      if (last.kind !== "password") {
        stop(
          `The ${role} password was set, but logging in as ${role} was then refused for another reason: ${last.message} ${next}`,
        );
      }
    }

    if (!last.ok) {
      stop(
        `The ${role} password was set, but logging in as ${role} was still refused after ${attempts} attempts over ${boundSeconds} seconds; the pooler may hold the old credentials longer. ${next}`,
      );
    }

    const waited = Math.round((now() - changedAt) / 1000);
    log(
      `Set the ${role} password; it logged in on attempt ${attempts}, ${waited} s after the change.`,
    );
    outcomes.push({ role, changed: true, attempts, waitedSeconds: waited });
  }

  return outcomes;
}

export const SITE_PRESENTATION_SWEEP =
  "scripts/cms/sweep-site-presentations.mjs";

export function requireSweepInputs(settings, env) {
  if (env) {
    cmsRolePasswords(env);
  }

  if (!settings.cmsRuntimeDatabaseUrl) {
    stop(
      "RELEASE_CMS_RUNTIME_PASSWORD is not set: the Site presentation sweep runs Payload as cms_runtime. Nothing was changed.",
    );
  }

  assertTarget(settings, "cms_runtime", settings.cmsRuntimeDatabaseUrl);

  const verified =
    new URL(settings.cmsRuntimeDatabaseUrl).searchParams.get("sslmode") ===
    "verify-full";

  if (verified && !settings.databaseCa) {
    stop(
      "RELEASE_DATABASE_SSL_CA is not set: the Site presentation sweep verifies the pooler's certificate against the project's CA. Nothing was changed.",
    );
  }

  return { databaseUrl: settings.cmsRuntimeDatabaseUrl, verified };
}

function sweepEnvironment(settings, runtime, secret) {
  return childEnvironment({
    PAYLOAD_DATABASE_URI: runtime.databaseUrl,
    PAYLOAD_DATABASE_SSL_CA: runtime.verified ? settings.databaseCa : "",
    PAYLOAD_MIGRATION_DATABASE_URI: "",
    PAYLOAD_DATABASE_POOL_MAX: "2",
    PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
    PAYLOAD_SECRET: secret,
    NODE_ENV: "production",
    SKIP_ENV_VALIDATION: "1",
    NEXT_PUBLIC_SUPABASE_URL: `https://${settings.projectRef}.supabase.co`,
    SUPABASE_DB_URL: "",
    CMS_SWEEP_ENVIRONMENT: settings.environment,
    CMS_SWEEP_PROJECT_REF: settings.projectRef,
    CMS_SWEEP_ALLOW_LOOPBACK: settings.allowLoopback ? "1" : "",
  });
}

export const SWEEP_RERUN =
  'This release stopped after its migrations, before the gates, the heads and the deployment. Start a fresh dispatch of the release workflow from branch production (operation release) rather than GitHub\'s Re-run: every write of the sweep is idempotent (docs/ops/release-job.md, "If the Site presentation sweep stops").';

export function sweepSitePresentations({
  settings,
  query = queryJson,
  runCommand = spawnSync,
  log = console.log,
  next = SWEEP_RERUN,
}) {
  assertTarget(settings);
  const runtime = requireSweepInputs(settings);

  const state = readSitePresentationState({
    databaseUrl: settings.databaseUrl,
    query,
  });

  if (!state.presentationsTable) {
    stop(
      `cms.site_presentations does not exist after Payload's migrations, so no Site can be presented. ${next}`,
    );
  }

  const judged = judgeSitePresentations(state);

  if (judged.orphans.length + judged.mismatches.length > 0) {
    stop(
      `Site presentations do not match Core: ${describeSitePresentationProblems(judged)}. The sweep wrote nothing; repair each as ${SITE_PRESENTATION_REPAIR} says. ${next}`,
    );
  }

  if (judged.missing.length === 0) {
    log(
      `Site presentations: all ${state.sites.length} Site(s) have theirs; none handed to the sweep.`,
    );

    return { handed: 0 };
  }

  log(
    `Site presentations: handing ${judged.missing.length} of ${state.sites.length} Site(s) to the sweep, which runs Payload as cms_runtime.`,
  );
  const secret = randomBytes(32).toString("hex");
  const encodedPassword = new URL(runtime.databaseUrl).password;

  const secrets = [
    secret,
    decodeURIComponent(encodedPassword),
    encodedPassword,
  ];

  const result = runCommand("bun", [SITE_PRESENTATION_SWEEP], {
    cwd: repoRoot,
    env: sweepEnvironment(settings, runtime, secret),
    input: JSON.stringify(judged.missing),
    encoding: "utf-8",
    maxBuffer: 16 << 20,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
  });

  const printed = sweepOutput(result, secrets);

  for (const line of printed) {
    log(line);
  }

  if (result.error || result.status !== 0) {
    stop(
      `The Site presentation sweep stopped (exit ${result.status ?? result.error?.code ?? "unknown"}${printed.length ? `: ${printed.at(-1)}` : ""}). Every presentation it wrote is kept, and the next fresh dispatch writes only those still missing. ${next}`,
    );
  }

  const after = judgeSitePresentations(
    readSitePresentationState({ databaseUrl: settings.databaseUrl, query }),
  );

  const stillMissing = judged.missing.filter((site) =>
    after.missing.some((left) => left.id === site.id),
  );

  if (
    after.orphans.length + after.mismatches.length > 0 ||
    stillMissing.length
  ) {
    stop(
      `The Site presentation sweep ended, but ${[describeSitePresentationProblems(after), ...stillMissing.map((site) => `Site ${site.id} still has no presentation`)].filter(Boolean).join("; ")}. ${next}`,
    );
  }

  log(
    `Site presentations: handed ${judged.missing.length} Site(s) without a presentation to the sweep; each has its presentation now, as do all ${state.sites.length} Site(s) read.`,
  );

  return { handed: judged.missing.length };
}

function runChecked(runCommand, label, command, args, env) {
  const result = runCommand(command, args, {
    cwd: repoRoot,
    env,
    stdio: "inherit",
    shell: false,
  });

  if (result.error || result.status !== 0) {
    stop(
      `${label} failed (exit ${result.status ?? result.error?.code ?? "unknown"}).`,
    );
  }
}

/**
 * The pinned Supabase CLI reads the password of a `--db-url` that carries
 * none from PGPASSWORD (checked on 2.121.0), so it stays off the command line.
 * splitPassword clears both password locations; the target check
 * refuses a hosted address with a password in its query (review M1).
 * It reads the CA file the address names (withDatabaseCaFile) and, under
 * sslmode=verify-full, verifies the chain to it and the host name (its
 * TypeScript connection layer on node-postgres; checked on 2.121.0).
 * The repository wrapper's reset guard reads the marker the same way
 * (scripts/lib/psql.mjs keeps an ambient PGPASSWORD). SUPABASE_CLI_FORCE_PINNED
 * makes the wrapper run only the CLI the workflow installed, which must report
 * the pinned version; it never fetches one.
 */
function supabaseCli(runCommand, label, args, settings) {
  const { url, password } = splitPassword(settings.databaseUrl);
  runChecked(
    runCommand,
    label,
    process.execPath,
    ["scripts/supabase-cli.mjs", ...args, "--db-url", url, "--yes"],
    childEnvironment({ SUPABASE_CLI_FORCE_PINNED: "1", PGPASSWORD: password }),
  );
}

export function pushSupabaseMigrations({ settings, runCommand = spawnSync }) {
  supabaseCli(runCommand, "Supabase migrations", ["db", "push"], settings);
}

/** The Supabase CLI version scripts/supabase-cli.mjs pins: one pin for the repository. */
export function pinnedSupabaseCliVersion(root = repoRoot) {
  const wrapper = readFileSync(
    path.join(root, "scripts", "supabase-cli.mjs"),
    "utf-8",
  );

  const version = /PINNED_SUPABASE_CLI_VERSION\s*=\s*"(\d+\.\d+\.\d+)"/.exec(
    wrapper,
  )?.[1];

  if (!version) {
    stop("scripts/supabase-cli.mjs pins no Supabase CLI version.");
  }

  return version;
}

/**
 * Stops, before anything is reset, unless the CLI on the PATH reports the
 * version scripts/supabase-cli.mjs pins.
 */
function requirePinnedSupabaseCli(runCommand) {
  const pinned = pinnedSupabaseCliVersion();

  const probe = runCommand("supabase", ["--version"], {
    env: childEnvironment(),
    encoding: "utf-8",
    shell: false,
  });

  const found =
    !probe.error && probe.status === 0 ? String(probe.stdout ?? "").trim() : "";

  if (found !== pinned) {
    stop(
      `A rebuild needs the Supabase CLI ${pinned} on the PATH (found ${found || "none"}); the release workflow installs it with supabase/setup-cli. Nothing was reset.`,
    );
  }
}

/**
 * The one reset that does not go through `bun run supabase`. That wrapper
 * refuses to reset a database not marked disposable (WP1.1), and the first
 * rebuild may start without a marker: it is the named
 * exception of plan 7.5. It runs only here, in the release job's dispatched
 * first-rebuild step, after the checks in rebuild(): the target project, a
 * database with no recorded head and no protected marker, the owner's census sign-off (or a provably empty
 * new project) and the typed confirmation. It uses the same pinned CLI: the
 * one the release workflow installs with supabase/setup-cli, never one fetched
 * at run time (npx inside the repository stops on the root package.json's
 * overrides). requirePinnedSupabaseCli checks it before anything is reset.
 */
function firstRebuildReset(runCommand, settings) {
  const { url, password } = splitPassword(settings.databaseUrl);
  runChecked(
    runCommand,
    "Supabase reset (first rebuild)",
    "supabase",
    ["db", "reset", "--db-url", url, "--yes"],
    childEnvironment({ PGPASSWORD: password }),
  );
}

/**
 * Payload migrations as cms_owner, through the repository's guarded wrapper.
 * WP1.2's runner migrates a hosted CMS schema only from
 * PAYLOAD_MIGRATION_DATABASE_URI (scripts/cms/lib/migration-connection.mjs);
 * the run-time variable is left empty, so no other login is in reach. Over
 * TLS the connection is verified against the project's CA: Payload reads it
 * from PAYLOAD_DATABASE_SSL_CA, and the runner's own psql check from the file
 * PGSSLROOTCERT names.
 */
export function payloadMigrate({ settings, runCommand = spawnSync }) {
  if (!settings.cmsOwnerDatabaseUrl) {
    stop("RELEASE_CMS_OWNER_PASSWORD is not set.");
  }

  assertTarget(settings, "cms_owner", settings.cmsOwnerDatabaseUrl);

  const verified =
    new URL(settings.cmsOwnerDatabaseUrl).searchParams.get("sslmode") ===
    "verify-full";

  if (verified && !settings.databaseCa) {
    stop(
      "RELEASE_DATABASE_SSL_CA is not set: Payload verifies the pooler's certificate against the project's CA.",
    );
  }

  const dir = verified
    ? mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "ca-"))
    : null;

  try {
    const tls = {};

    if (dir) {
      const caFile = path.join(dir, "root.crt");
      writeFileSync(caFile, settings.databaseCa, { mode: 0o600 });
      tls.PAYLOAD_DATABASE_SSL_CA = settings.databaseCa;
      tls.PGSSLROOTCERT = caFile;
    }

    runChecked(
      runCommand,
      "Payload migrations",
      "bun",
      ["run", "cms:migrate"],
      childEnvironment({
        ...tls,
        PAYLOAD_MIGRATION_DATABASE_URI: settings.cmsOwnerDatabaseUrl,
        PAYLOAD_DATABASE_URI: "",
        PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
        CMS_HOSTED_MIGRATION_REF: settings.projectRef,
        CMS_HOSTED_MIGRATION_ROLE: "cms_owner",
        NEXT_PUBLIC_SUPABASE_URL: `https://${settings.projectRef}.supabase.co`,
        SKIP_ENV_VALIDATION: "1",
        SUPABASE_DB_URL: "",
      }),
    );
  } finally {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/**
 * A login of auth.users (alias u) whose bcrypt hash matches one of the
 * published passwords in the psql variable :'published' (a JSON array). Only
 * the server compares; the published passwords are public anyway.
 */
const PUBLISHED_LOGIN = `u.encrypted_password LIKE '$2%'
    AND EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements_text(:'published'::jsonb) AS p(value)
                 WHERE extensions.crypt(p.value, u.encrypted_password) = u.encrypted_password)`;

/** What to do about a database whose logins carry a published password. */
export const PUBLISHED_PASSWORD_REPAIR =
  'Dispatch Release with operation replace-seeded-login-passwords for this environment (docs/ops/release-job.md, "If seeded logins keep a published password")';

/**
 * How many logins carry a password the repository publishes. A database with
 * no auth.users table has no login, so none.
 */
export function countPublishedLogins({
  settings,
  root = repoRoot,
  query = queryJson,
}) {
  const { published_logins: count } = query({
    databaseUrl: settings.databaseUrl,
    label: "find logins with a published password",
    variables: {
      RELEASE_PUBLISHED_PASSWORDS: JSON.stringify(
        publishedLoginPasswords(root),
      ),
    },
    sql: `\\getenv published RELEASE_PUBLISHED_PASSWORDS
SELECT to_regclass('auth.users') IS NOT NULL AS has_logins \\gset
\\if :has_logins
SELECT json_build_object('published_logins',
  (SELECT count(*) FROM auth.users AS u WHERE ${PUBLISHED_LOGIN}))::text;
\\else
SELECT json_build_object('published_logins', 0)::text;
\\endif`,
  });

  return count;
}

export function preflight({
  settings,
  root = repoRoot,
  query = queryJson,
  log = console.log,
}) {
  assertTarget(settings);

  const health = readReleaseHealth({
    databaseUrl: settings.databaseUrl,
    query,
  });

  if (!health) {
    stop(
      "The database has no release health function: it predates WP1 or its setup is incomplete. Dispatch first-rebuild with the census link only if no head exists and the marker is absent or disposable.",
    );
  }

  if (health.environment === null) {
    if (Object.values(health.heads).some(Boolean)) {
      stop(
        "The database has no environment marker but has a recorded head. First-rebuild is forbidden; stop and consult the owner.",
      );
    }

    stop(
      "The database has no environment marker or recorded head. Dispatch first-rebuild with the census link and fresh owner approval.",
    );
  }

  if (!settings.policy.markers.includes(health.environment)) {
    stop(
      `The ${settings.environment} release refuses a database marked ${health.environment}.`,
    );
  }

  if (
    settings.policy.rebuild === "first-only" &&
    !Object.values(health.heads).some(Boolean)
  ) {
    if (health.environment !== "disposable") {
      stop(
        `This database has no recorded head and is marked ${health.environment}. The marker forbids first-rebuild; stop and consult the owner.`,
      );
    }

    stop(
      "This database has no recorded head. Dispatch first-rebuild again with the census link, typed confirmation and fresh owner approval.",
    );
  }

  // A rebuild that stopped between its seed and the replacement of the seed's
  // password leaves that published password live (record D-24).
  // Review K3: a rebuild that stopped after it reopened postgres's defaults
  // in public, and before the chain closed them, must not be migrated.
  const defaults = query({
    databaseUrl: settings.databaseUrl,
    sql: DEFAULTS_OPEN_SQL,
    label: "read the default privileges of postgres in public",
  });

  if (defaults?.open) {
    stop(
      [
        "The default privileges of postgres grant access to anon, authenticated, or PUBLIC, globally or in schema public; nothing was migrated or deployed.",
        "Inspect the grants with psql's \\ddp.",
        "Revoke each offending grant with ALTER DEFAULT PRIVILEGES FOR ROLE postgres [IN SCHEMA public] REVOKE <privileges> ON <object type> FROM <grantee>, then rerun the release.",
        "Omit IN SCHEMA public for a global grant.",
        "First-rebuild is an option only when no head is recorded and the marker is absent or disposable.",
      ].join(" "),
    );
  }

  const published = countPublishedLogins({ settings, root, query });

  if (published > 0) {
    stop(
      `${published} login(s) carry a password published in the repository: a rebuild stopped between its seed and the replacement of that password. Nothing was migrated or deployed. ${PUBLISHED_PASSWORD_REPAIR}, then release again.`,
    );
  }

  const { checks } = checkLedgers({
    databaseUrl: settings.databaseUrl,
    root,
    query,
  });

  for (const check of checks) {
    log(
      `${check.ledger}: ${check.pending.length} pending, database head ${check.databaseHead ?? "none"}, source head ${check.sourceHead ?? "none"}${check.ahead.length ? `, database ahead by ${check.ahead.length}` : ""}`,
    );
  }

  checkSitePresentations({ databaseUrl: settings.databaseUrl, query, log });
  log(`Target ${settings.projectRef} is marked ${health.environment}.`);

  return { marker: health.environment, checks };
}

/**
 * Gives every login the seed created with a password published in the
 * repository (scripts/lib/published-passwords.mjs) the password of
 * RELEASE_SEED_LOGIN_PASSWORD instead (record D-24). Only an Argon2id
 * verifier computed on the runner reaches the server; a published password
 * is matched against each bcrypt hash on the server. Stops if any login
 * still carries a published password afterwards.
 */
export function replaceSeededLoginPasswords({
  settings,
  password,
  root = repoRoot,
  query = queryJson,
  log = console.log,
}) {
  const published = publishedLoginPasswords(root);
  const matches = PUBLISHED_LOGIN;

  const result = query({
    databaseUrl: settings.databaseUrl,
    label: "replace the seeded login passwords",
    variables: {
      RELEASE_LOGIN_VERIFIER: argon2idVerifier(password),
      RELEASE_PUBLISHED_PASSWORDS: JSON.stringify(published),
    },
    sql: `\\getenv verifier RELEASE_LOGIN_VERIFIER
\\getenv published RELEASE_PUBLISHED_PASSWORDS
UPDATE auth.users AS u SET encrypted_password = :'verifier', updated_at = pg_catalog.now()
 WHERE ${matches};
SELECT json_build_object(
  'seeded_logins', (SELECT count(*) FROM auth.users WHERE encrypted_password = :'verifier'),
  'published', (SELECT count(*) FROM auth.users AS u WHERE ${matches})
)::text;`,
  });

  if (result.published !== 0) {
    stop(
      `${result.published} login(s) still carry a password published in the repository; the rebuilt database must not be used.`,
    );
  }

  log(
    `Replaced the published password of ${result.seeded_logins} seeded login(s) with RELEASE_SEED_LOGIN_PASSWORD.`,
  );

  return result;
}

/**
 * The dispatched operation replace-seeded-login-passwords: repairs a database
 * whose seeded logins still carry a password the repository publishes, which
 * a rebuild that stopped between its seed and the replacement leaves behind.
 * It gives those logins RELEASE_SEED_LOGIN_PASSWORD, as the rebuild would
 * have, resets nothing and touches no other login.
 */
export function repairSeededLoginPasswords({
  settings,
  env = process.env,
  root = repoRoot,
  query = queryJson,
  log = console.log,
}) {
  assertTarget(settings);
  const password = env.RELEASE_SEED_LOGIN_PASSWORD;

  try {
    assertLoginPassword(password, "RELEASE_SEED_LOGIN_PASSWORD");
  } catch (error) {
    stop(error.message);
  }

  return replaceSeededLoginPasswords({ settings, password, root, query, log });
}

const NOTHING_AFTER_FAILED_PUSH =
  "Nothing after the push ran: not the Core surface hosts, the CMS role passwords, Payload's migrations, the gates, the heads or the deployment, so nothing was deployed.";

const FRESH_DISPATCH =
  "start a fresh dispatch of the release workflow from branch production (operation release) rather than GitHub's Re-run; db push resumes at the first migration the Supabase ledger does not hold.";

const UNHELD_UNREAD =
  "the first migration of this release the Supabase ledger does not hold";

function stepsAfterFailedPush(unheld) {
  if (unheld === null) {
    return `Fix what the error above names, then ${FRESH_DISPATCH}`;
  }

  return `Before a fresh dispatch, run the committed-check of ${unheld} (in its header under "Recovery.", or worked out from the file): if it committed, repair its ledger row as docs/ops/release-job.md says under "If the migration committed but its ledger row is missing" and do not run the file again. Only once the check shows that ${unheld} rolled back, fix what the error above names (the migration, or the data it refuses). Then ${FRESH_DISPATCH}`;
}

function describeStoppedPush({ settings, query, carried }) {
  let applied;

  try {
    applied = readSupabaseLedger({ databaseUrl: settings.databaseUrl, query });
  } catch (error) {
    return {
      ledger: `The Supabase ledger could not be read after the push (${error instanceof Error ? error.message : String(error)}), so this run cannot say which migration of this release it does not hold: read supabase_migrations.schema_migrations first.`,
      unheld: UNHELD_UNREAD,
    };
  }

  const appliedSet = new Set(applied);
  const left = carried.filter((version) => !appliedSet.has(version));
  const head = [...applied].sort().at(-1) ?? "none";

  if (carried.length === 0) {
    return {
      ledger: `The Supabase ledger already held every Supabase migration of this release before the push, and its head is ${head}.`,
      unheld: null,
    };
  }

  const held = carried.length - left.length;

  if (left.length === 0) {
    return {
      ledger: `The Supabase ledger holds ${carried.length === 1 ? "the one Supabase migration" : `all ${carried.length} Supabase migrations`} this release carries, and its head is ${head}.`,
      unheld: null,
    };
  }

  if (held === 0) {
    return {
      ledger: `The Supabase ledger holds none of the ${carried.length} Supabase migrations this release carries, and its head is ${head}: the first of them it does not hold is ${left[0]}.`,
      unheld: left[0],
    };
  }

  return {
    ledger: `The Supabase ledger holds ${held} of the ${carried.length} Supabase migrations this release carries, and its head is ${head}: the first of them it does not hold is ${left[0]}, and it does not hold ${left.length - 1} more after it. The ${held} it holds stay applied: db push does not roll back a migration the ledger records.`,
    unheld: left[0],
  };
}

const RESCREEN_TALLY_SQL = `SELECT json_build_object(
  'withdrawn', (SELECT count(*) FROM public.audit_logs WHERE action = 'site_release.withdrawn_on_rescreen')
)::text;`;

export function reportRescreenWithdrawals({
  databaseUrl,
  query = queryJson,
  log = console.log,
}) {
  let tally;

  try {
    tally = query({
      databaseUrl,
      sql: RESCREEN_TALLY_SQL,
      label: "read the name re-screen tally",
    });
  } catch (error) {
    stop(
      `Could not read how many live releases the name re-screen withdrew: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const withdrawn = tally?.withdrawn;

  if (!Number.isSafeInteger(withdrawn) || withdrawn < 0) {
    stop(
      "The name re-screen tally was not a count; read public.audit_logs where action = 'site_release.withdrawn_on_rescreen' before deploying.",
    );
  }

  log(
    `Name re-screen (migration 20261204010000): ${withdrawn} live release(s) withdrawn. Above zero, read which heads were withdrawn and tell each organization's staff (docs/ops/release-job.md).`,
  );

  return withdrawn;
}

function refusePending(checks, after) {
  const pending = checks.filter((check) => check.pending.length > 0);

  if (pending.length > 0) {
    stop(
      `Migrations still pending after ${after}: ${pending.map((check) => `${check.ledger} ${check.pending.join(", ")}`).join("; ")}`,
    );
  }
}

export function migrate({
  settings,
  env = process.env,
  root = repoRoot,
  surfaceHosts = readCoreSurfaceHostsFile(root),
  query = queryJson,
  run = runPsql,
  runCommand = spawnSync,
  log = console.log,
  sleep,
  now,
}) {
  const hosts = coreSurfaceHostsFor({
    environment: settings.environment,
    file: surfaceHosts,
  });

  const { checks: before } = preflight({ settings, root, query, log });
  requireSweepInputs(settings, env);

  try {
    pushSupabaseMigrations({ settings, runCommand });
  } catch (error) {
    if (!(error instanceof ReleaseStopError)) {
      throw error;
    }

    const { ledger, unheld } = describeStoppedPush({
      settings,
      query,
      carried:
        before.find((check) => check.ledger === "supabase")?.pending ?? [],
    });

    stop(
      `${error.message} ${ledger} ${NOTHING_AFTER_FAILED_PUSH} ${stepsAfterFailedPush(unheld)}`,
    );
  }

  if (hosts === null) {
    log(
      "The preview release has no Core surface hosts. Skipping the host write and read-back.",
    );
  } else {
    writeCoreSurfaceHosts({ settings, hosts, query, run, log });
  }

  // Plan 7.5: after the role migration, before Payload logs in as cms_owner.
  // Every release makes the secrets log in, so a restore (whose backup drops
  // custom role passwords, plan 8.5) is repaired by the next release too.
  // Default privileges stay as the chain left them: only a rebuild, which
  // resets, puts the platform's back.
  setCmsRolePasswords({
    settings,
    env,
    query,
    run,
    log,
    sleep,
    now,
    next: "This release stopped before Payload's migrations, the gates, the heads and the deployment, so nothing was deployed. Wait two minutes, then start a fresh dispatch of the release workflow from branch production (operation release) rather than GitHub's Re-run; a password that then logs in is left alone.",
    nextUnchanged:
      "Supabase migrations may already be applied. This release stopped before Payload's migrations, the gates, the heads and the deployment, so nothing was deployed. Fix what the refusal names, then start a fresh dispatch of the release workflow from branch production (operation release) rather than GitHub's Re-run.",
  });
  payloadMigrate({ settings, runCommand });

  const { checks } = checkLedgers({
    databaseUrl: settings.databaseUrl,
    root,
    query,
  });

  refusePending(checks, "the migrate step");
  log("Both ledgers hold every source migration.");
  reportRescreenWithdrawals({ databaseUrl: settings.databaseUrl, query, log });
  sweepSitePresentations({ settings, query, runCommand, log });
}

export function gates({
  settings,
  replayFingerprintFile,
  query = queryJson,
  catalogGates = runCatalogGates,
  log = console.log,
}) {
  assertTarget(settings);

  if (!replayFingerprintFile) {
    stop("RELEASE_REPLAY_FINGERPRINT names no fingerprint of CI's replay.");
  }

  const catalog = catalogGates({ databaseUrl: settings.databaseUrl });
  log(catalog.report);
  const replay = readFingerprint(replayFingerprintFile);

  const target = captureFingerprint({
    databaseUrl: settings.databaseUrl,
    query,
  });

  const diff = diffFingerprints(replay, target);
  log(
    formatFingerprintDiff(diff, {
      expectedLabel: "CI replay",
      actualLabel: settings.projectRef,
    }),
  );

  if (!catalog.ok || !diff.equal) {
    stop(
      "Catalog gates failed; the expected heads were not recorded and nothing was deployed.",
    );
  }

  return { digest: target.digest };
}

/**
 * Records the heads the database now holds. The heads are read from the
 * ledgers, not from source, so a production release from an older commit never
 * lowers what an earlier release recorded.
 */
export function recordHeads({
  settings,
  together = false,
  query = queryJson,
  run = runPsql,
  log = console.log,
}) {
  assertTarget(settings);

  const applied = readAppliedMigrations({
    databaseUrl: settings.databaseUrl,
    query,
  });

  const heads = {
    supabase: [...applied.supabase].sort().at(-1) ?? null,
    payload: [...applied.payload].sort().at(-1) ?? null,
  };

  if (together) {
    if (!heads.supabase || !heads.payload) {
      stop("Both migration heads are required before closing the bootstrap.");
    }

    run({
      databaseUrl: settings.databaseUrl,
      label: "record both candidate migration heads",
      variables: { SUPABASE_HEAD: heads.supabase, PAYLOAD_HEAD: heads.payload },
      sql: `BEGIN;
\\getenv supabase_head SUPABASE_HEAD
\\getenv payload_head PAYLOAD_HEAD
SELECT ${RELEASE_DATABASE_CONTRACT.recordHeadFunction}('supabase', :'supabase_head');
SELECT ${RELEASE_DATABASE_CONTRACT.recordHeadFunction}('payload', :'payload_head');
COMMIT;`,
    });
  } else {
    for (const [ledger, head] of Object.entries(heads)) {
      // An empty ledger has no head to record.
      if (head === null) {
        continue;
      }

      run({
        databaseUrl: settings.databaseUrl,
        label: `record the ${ledger} migration head`,
        variables: { RELEASE_LEDGER: ledger, RELEASE_HEAD: head },
        sql: `\\getenv ledger RELEASE_LEDGER
  \\getenv head RELEASE_HEAD
  SELECT ${RELEASE_DATABASE_CONTRACT.recordHeadFunction}(:'ledger', :'head');`,
      });
    }
  }

  const health = readReleaseHealth({
    databaseUrl: settings.databaseUrl,
    query,
  });

  if (
    !health ||
    health.heads.supabase !== heads.supabase ||
    health.heads.payload !== heads.payload
  ) {
    stop("The recorded heads did not read back as written.");
  }

  log(
    `Recorded expected heads: supabase ${heads.supabase ?? "none"}, payload ${heads.payload ?? "none"}.`,
  );

  return heads;
}

/** The dispatched marker step (plan 7.5): forward only, on a typed confirmation. */
export function setEnvironmentMarker({
  settings,
  marker,
  confirmation,
  query = queryJson,
  run = runPsql,
  log = console.log,
}) {
  assertTarget(settings);

  if (confirmation !== `${settings.projectRef}:${marker}`) {
    stop(`Type ${settings.projectRef}:${marker} to confirm the marker change.`);
  }

  const health = readReleaseHealth({
    databaseUrl: settings.databaseUrl,
    query,
  });

  const current = health?.environment ?? null;

  if (!isForwardMarkerChange(current, marker)) {
    stop(
      `The marker moves forward only; ${current ?? "no marker"} cannot become ${marker}.`,
    );
  }

  run({
    databaseUrl: settings.databaseUrl,
    label: "set environment marker",
    variables: { RELEASE_MARKER: marker },
    sql: `\\getenv marker RELEASE_MARKER
SELECT ${RELEASE_DATABASE_CONTRACT.advanceMarkerFunction}(:'marker');`,
  });
  const after = readReleaseHealth({ databaseUrl: settings.databaseUrl, query });

  if (after?.environment !== marker) {
    stop("The marker did not read back as set.");
  }

  log(`Environment marker of ${settings.projectRef}: ${current} -> ${marker}.`);
}

/**
 * The platform's default privileges for `postgres` in `public`: the one file
 * the replay applies before the chain (scripts/verify/supabase-migrations.mjs
 * --hosted-defaults) and a rebuild applies before its reset.
 */
export const HOSTED_DEFAULT_PRIVILEGES =
  "scripts/sql/hosted-default-privileges.sql";

/**
 * Puts the platform's default privileges back before a rebuild resets the
 * database. A hosted reset (the pinned CLI's `db reset`) drops the schemas the
 * chain made and every object in `public`, but not `public` itself, so it
 * keeps the default privileges `postgres` holds there as the chain left them,
 * and the chain changes them (stage 1 closes them for anon and authenticated).
 * Without this, a rebuild of a rebuilt project starts from the chain's end
 * state rather than where a fresh project starts: the functions made before
 * that change lack the grants a fresh project gives them, and the fingerprint
 * gate stops the release (WP1.6, the second rebuild of the preview project).
 * Every statement of the file runs as the release login, `postgres`: the
 * defaults are its own, and as the database's owner it may grant on `public`.
 * Only the two rebuilds call this; `migrate` never resets, so it keeps the
 * chain's own defaults. The file runs in one transaction, so a failure part
 * way applies nothing (review H1.2).
 *
 * The file only grants, so any other default privilege of `postgres` would
 * survive it and the reset: a grant to another role in `public`, or any entry
 * for every schema, such as a revoke from PUBLIC. The gates would then fail
 * only after the reset, which cannot be undone. So the restore first works
 * out, from the file itself and in a transaction it rolls back, what a replay
 * starts from: the file applied to no default privileges of `postgres` in
 * `public`. It then puts the platform's defaults back and commits only if
 * `postgres`'s default privileges are exactly that and it holds none for
 * every schema; otherwise it names each entry that differs and changes
 * nothing (review H5).
 */
const POSTGRES_DEFAULT_ENTRIES = (
  where,
) => `(SELECT coalesce(string_agg(entry, ' ' ORDER BY entry), '') FROM (
  SELECT CASE d.defaclobjtype WHEN 'r' THEN 'tables' WHEN 'S' THEN 'sequences'
              WHEN 'f' THEN 'functions' WHEN 'T' THEN 'types' WHEN 'n' THEN 'schemas'
              ELSE d.defaclobjtype::text END || ':' || coalesce(item::text, '<empty>') AS entry
  FROM pg_default_acl d LEFT JOIN LATERAL unnest(d.defaclacl) AS item ON true
  WHERE d.defaclrole = 'postgres'::regrole AND ${where}) AS entries)`;

const CLEAR_PUBLIC_DEFAULTS_SQL = `DO $clear$
DECLARE
  entry record;
BEGIN
  FOR entry IN
    SELECT DISTINCT d.defaclobjtype AS kind,
           CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                ELSE quote_ident(pg_get_userbyid(a.grantee)) END AS grantee
    FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) AS a
    WHERE d.defaclrole = 'postgres'::regrole
      AND d.defaclnamespace = 'public'::regnamespace
  LOOP
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON %s FROM %s',
      CASE entry.kind WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES'
                      WHEN 'f' THEN 'FUNCTIONS' ELSE 'TYPES' END,
      entry.grantee);
  END LOOP;
END
$clear$;`;

const CHECK_RESTORED_DEFAULTS_SQL = `SELECT format('DO %L', format('BEGIN RAISE EXCEPTION ''%%'', %L; END',
  'postgres holds default privileges a replay does not start from, after the platform''s were put back: '
  || found.diff || '. Remove each, or record why it stays, then rebuild.'))
FROM (
  SELECT string_agg(x, '; ' ORDER BY x) AS diff FROM (
    (SELECT 'unexpected in public ' || e FROM unnest(string_to_array(:'release_actual_defaults', ' ')) AS e
     EXCEPT
     SELECT 'unexpected in public ' || e FROM unnest(string_to_array(:'release_expected_defaults', ' ')) AS e)
    UNION ALL
    (SELECT 'missing in public ' || e FROM unnest(string_to_array(:'release_expected_defaults', ' ')) AS e
     EXCEPT
     SELECT 'missing in public ' || e FROM unnest(string_to_array(:'release_actual_defaults', ' ')) AS e)
    UNION ALL
    SELECT 'in every schema ' || e FROM unnest(string_to_array(:'release_global_defaults', ' ')) AS e
  ) AS differences(x)
) AS found
WHERE found.diff IS NOT NULL \\gexec`;

export function restoreHostedDefaultPrivileges({
  settings,
  root = repoRoot,
  run = runPsql,
  log = console.log,
}) {
  try {
    const file = readFileSync(
      path.join(root, HOSTED_DEFAULT_PRIVILEGES),
      "utf-8",
    );

    const defaults = file.endsWith("\n") ? file : `${file}\n`;

    const publicEntries = POSTGRES_DEFAULT_ENTRIES(
      "d.defaclnamespace = 'public'::regnamespace",
    );

    run({
      databaseUrl: settings.databaseUrl,
      sql: [
        // What a replay starts from, worked out from the file; never committed.
        "BEGIN;",
        CLEAR_PUBLIC_DEFAULTS_SQL,
        defaults,
        `SELECT ${publicEntries} AS release_expected_defaults \\gset`,
        "ROLLBACK;",
        // The restore itself, committed only when the result is exactly that.
        "BEGIN;",
        defaults,
        `SELECT ${publicEntries} AS release_actual_defaults, ${POSTGRES_DEFAULT_ENTRIES("d.defaclnamespace = 0")} AS release_global_defaults \\gset`,
        CHECK_RESTORED_DEFAULTS_SQL,
        "COMMIT;",
        "",
      ].join("\n"),
      label: "put back the platform's default privileges",
    });
  } catch (error) {
    stop(
      `The platform's default privileges could not be put back (${error.message}); nothing was reset.`,
    );
  }

  log(
    `Put back the platform's default privileges in public (${HOSTED_DEFAULT_PRIVILEGES}).`,
  );
}

/**
 * What a failed reset left, and what to run next (review K3). The restore
 * reopened postgres's defaults in public; the chain closes them again, and
 * an early migration writes the marker. So the marker and those defaults say
 * how far the chain got.
 */
/** The marker and postgres's defaults in public after a failed reset, or null when the database cannot be read (review K3). */
export function readStateAfterFailedReset({ settings, query = queryJson }) {
  try {
    return query({
      databaseUrl: settings.databaseUrl,
      sql: AFTER_FAILED_RESET_SQL,
      label: "read the marker and the defaults after the failed reset",
    });
  } catch {
    return null;
  }
}

function resetRecoveryStep(state, mode) {
  if (state.marker && state.marker !== "disposable") {
    return "This marker forbids a reset; stop and investigate with the owner.";
  }

  return mode === "first" || !state.marker
    ? "Fix the cause, then dispatch first-rebuild again with the census link, typed confirmation and fresh approval, provided no head has been recorded."
    : "Fix the cause. Rebuild it again.";
}

function failedResetMessage({ resetFailure, state, mode }) {
  const head = `The reset failed (${resetFailure.message}) after the platform's default privileges were put back.`;
  const guide = `docs/ops/release-job.md, "If the reset fails after this step"`;

  if (!state || typeof state.open !== "boolean") {
    return `${head} The database could not be read afterwards, so treat the default privileges of postgres in public as open to anon and authenticated; preflight refuses migrate while they are. Restore connectivity and inspect the marker, heads and defaults before selecting a recovery (${guide}).`;
  }

  const marker = state.marker
    ? `Its marker reads ${state.marker}`
    : "It has no marker";

  const defaults = state.open
    ? "the default privileges of postgres in public are open to anon and authenticated, as the restore left them: the chain did not get as far as closing them"
    : "the default privileges of postgres in public are closed again: the chain ran past the migration that closes them";

  const next = resetRecoveryStep(state, mode);

  const guard = state.open
    ? " Until then preflight refuses migrate on it."
    : "";

  return `${head} ${marker}, and ${defaults}. ${next}${guard} (${guide}).`;
}

const CLEAR_DISPOSABLE_OBJECTS_SQL = `SELECT format('DROP MATERIALIZED VIEW IF EXISTS public.%I CASCADE;', c.relname)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'm'
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
ORDER BY c.relname \\gexec
SELECT format('DROP VIEW IF EXISTS public.%I CASCADE;', c.relname)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'v'
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
ORDER BY c.relname \\gexec
SELECT format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I;', c.relname, con.conname)
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND con.contype = 'f'
  AND con.conislocal
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
ORDER BY c.relname, con.conname \\gexec
SELECT format('DROP TABLE IF EXISTS public.%I CASCADE;', c.relname)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p')
  AND NOT c.relispartition
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
ORDER BY c.relname \\gexec
SELECT format('DROP ROUTINE IF EXISTS public.%I(%s) CASCADE;', p.proname, pg_get_function_identity_arguments(p.oid))
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.prokind IN ('f', 'p')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
ORDER BY p.proname, p.oid \\gexec
DROP SCHEMA IF EXISTS cms CASCADE;
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS authz CASCADE;
DROP SCHEMA IF EXISTS tenant_guard CASCADE;
`;

export function clearDisposableObjectsBeforeReset({ settings, run, log }) {
  run({
    databaseUrl: settings.databaseUrl,
    sql: CLEAR_DISPOSABLE_OBJECTS_SQL,
    label: "clear disposable database objects before reset",
  });
  log(
    "Cleared disposable application schemas and public tables/routines in autocommit steps before reset.",
  );
}

const CENSUS_SIGNOFF =
  /^https:\/\/github\.com\/Asymmetric-al\/core\/(issues|pull)\/\d+(#issuecomment-\d+)?$/;

const EMPTY_SQL = `SELECT json_build_object(
  'relations', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')),
  'ledger', CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL THEN 0 ELSE 1 END
)::text;`;

/**
 * Rebuilds a database from source: put the platform's default privileges
 * back, drop what migrations made, apply every migration, seed, give the
 * seeded logins the release environment's password, then Payload migrations. The gates and the heads follow as the release's
 * next steps.
 *
 * - mode "first": first rebuild before either head is recorded, on a database with no marker or a disposable marker
 *   (plan 7.5). It takes the owner's census sign-off as its input, or, for a
 *   newly created project, proof that the database is empty.
 * - mode "disposable": the preview rebuild, only where the marker says
 *   disposable. That rule is the shared reset rule of WP1.1
 *   (scripts/lib/environment-marker.mjs), which this calls rather than
 *   repeating; the one-off first rebuild is the plan's named exception to it.
 */
export async function rebuild({
  settings,
  mode,
  signoff,
  confirmation,
  env = process.env,
  query = queryJson,
  run = runPsql,
  runCommand = spawnSync,
  requireDisposable = requireDisposableDatabaseShared,
  productionCandidateRef = PRODUCTION_CANDIDATE_PROJECT_REF,
  log = console.log,
  sleep,
  now,
}) {
  assertTarget(settings);

  if (
    productionCandidateRef !== null &&
    settings.projectRef === productionCandidateRef
  ) {
    stop(
      "This project is the production candidate. It is never reset or seeded.",
    );
  }

  if (confirmation !== `rebuild ${settings.projectRef}`) {
    stop(`Type "rebuild ${settings.projectRef}" to confirm the rebuild.`);
  }

  if (mode === "first") {
    const health = readReleaseHealth({
      databaseUrl: settings.databaseUrl,
      query,
    });

    const { marker, recorded } = health
      ? {
          marker: health.environment,
          recorded: Object.values(health.heads).some(Boolean),
        }
      : query({
          databaseUrl: settings.databaseUrl,
          label: "inspect partial release state",
          sql: `SELECT json_build_object(
          'marker', CASE WHEN to_regclass('platform.environment') IS NOT NULL THEN
            (xpath('//kind/text()',query_to_xml('SELECT kind FROM platform.environment',false,false,'')))[1]::text END,
          'recorded', CASE WHEN to_regclass('platform.migration_heads') IS NULL THEN false ELSE
            cardinality(xpath('//ledger/text()',query_to_xml('SELECT ledger FROM platform.migration_heads',false,false,''))) > 0 END)::text;`,
        });

    if (recorded !== false) {
      stop(
        "A recorded head permanently closes first-rebuild; do not reset this database.",
      );
    }

    if (marker !== null && marker !== "disposable") {
      stop(`The database is marked ${marker}; first-rebuild refuses it.`);
    }

    if (signoff === "empty-project") {
      const state = query({
        databaseUrl: settings.databaseUrl,
        sql: EMPTY_SQL,
        label: "check the project is empty",
      });

      if (marker !== null || state.relations !== 0 || state.ledger !== 0) {
        stop(
          "The project is not empty. Dispatch first-rebuild again with the owner's census sign-off link, typed confirmation and fresh approval.",
        );
      }
    } else if (!CENSUS_SIGNOFF.test(signoff ?? "")) {
      stop(
        "The first rebuild needs the owner's census sign-off: a link to the sign-off issue or comment in Asymmetric-al/core.",
      );
    }
  } else if (mode === "disposable") {
    if (settings.policy.rebuild !== "disposable") {
      stop(`The ${settings.environment} release never resets its database.`);
    }

    try {
      await requireDisposable({
        databaseUrl: settings.databaseUrl,
        action: "rebuild the preview database",
      });
    } catch (error) {
      stop(error.message);
    }
  } else {
    stop("The rebuild mode must be first or disposable.");
  }

  // The reset seeds logins with a password published in the repository, and
  // a hosted database never keeps one (record D-24): without the replacement
  // nothing is reset.
  const seedLoginPassword = env.RELEASE_SEED_LOGIN_PASSWORD;

  try {
    assertLoginPassword(seedLoginPassword, "RELEASE_SEED_LOGIN_PASSWORD");
  } catch (error) {
    stop(
      `${error.message} A hosted rebuild gives every seeded login that password in place of the one published in the repository; nothing was reset.`,
    );
  }

  requireSweepInputs(settings, env);
  // Both rebuilds, before anything touches the database: the preview rebuild's
  // wrapper checks the CLI too, but only after the defaults are back (H1.1).
  requirePinnedSupabaseCli(runCommand);
  log(
    `Rebuilding ${settings.projectRef} from source (${mode}${mode === "first" ? `, sign-off ${signoff}` : ""}).`,
  );
  // Before the reset, which keeps them: the rebuild starts where a fresh
  // project starts, as CI's replay does.
  restoreHostedDefaultPrivileges({ settings, run, log });
  let resetFailure = null;

  try {
    clearDisposableObjectsBeforeReset({ settings, run, log });

    if (mode === "first") {
      firstRebuildReset(runCommand, settings);
    } else {
      // The wrapper applies WP1.1's reset rule again on its own.
      supabaseCli(runCommand, "Supabase reset", ["db", "reset"], settings);
    }
  } catch (error) {
    resetFailure = error;
  }

  // At once, before anything else reads or uses the database, and after any
  // reset that was attempted, whatever its outcome: a reset that failed after
  // its seed has left the published password live.
  try {
    replaceSeededLoginPasswords({
      settings,
      password: seedLoginPassword,
      query,
      log,
    });
  } catch (error) {
    stop(
      `${resetFailure ? `The reset failed (${resetFailure.message}), and the` : "The"} replacement of the seeded logins' password failed: ${error.message} Seeded logins may still carry the password published in the repository, and anyone who knows it could sign in: do not use the database. Fix the cause, then ${PUBLISHED_PASSWORD_REPAIR.replace(/^D/, "d")}; until then every release of this database stops at its preflight.`,
    );
  }

  // Review H1.3: the defaults are open again, and a reset that failed before
  // it dropped anything leaves the whole chain under them. migrate would then
  // create every new table, sequence and function in public open to both.
  if (resetFailure) {
    const state = readStateAfterFailedReset({ settings, query });
    stop(failedResetMessage({ resetFailure, state, mode }));
  }

  const fixtures = checkSeedCounts({
    expectations: readSeedExpectations(),
    count: (table) =>
      String(
        query({
          databaseUrl: settings.databaseUrl,
          sql: countSql(table),
          label: `count seeded rows in ${table}`,
        }),
      ),
  });

  if (!fixtures.ok) {
    stop(
      `The seed did not match its expectations; stopped before Payload. ${fixtures.lines.join("; ")}. Fix the seed configuration, then ${mode === "first" ? "dispatch first-rebuild again with the census link and fresh approval" : "rebuild preview again"}.`,
    );
  }

  // The marker migration writes `disposable` when public.profiles,
  // public.donors and public.donations are empty, as they are right after the
  // reset drops and recreates them. Anything else is a failed rebuild.
  const after = readReleaseHealth({ databaseUrl: settings.databaseUrl, query });

  if (after?.environment !== "disposable") {
    stop(
      `The database is not marked disposable after the migrations (it reads ${after?.environment ?? "no marker"}). The rebuild stopped before the CMS role passwords and Payload's migrations; nothing was deployed.`,
    );
  }

  setCmsRolePasswords({
    settings,
    env,
    query,
    run,
    log,
    sleep,
    now,
    next:
      mode === "first"
        ? "This first rebuild stopped after the reset and the seed, before Payload's migrations, the gates and the heads. Wait two minutes, then dispatch first-rebuild again with the census link, typed confirmation and fresh approval."
        : "This rebuild stopped after the reset and the seed, before Payload's migrations, the gates and the heads. Wait two minutes, then rebuild again; a password that then logs in is left alone.",
    nextUnchanged:
      mode === "first"
        ? "This first rebuild stopped after reset and seed, before Payload, the gates and the heads. Fix what the refusal names, then dispatch first-rebuild again with the census link, typed confirmation and fresh approval."
        : "This rebuild stopped after the reset and the seed, before Payload's migrations, the gates and the heads. Fix what the refusal names, then rebuild again.",
  });
  payloadMigrate({ settings, runCommand });
  const { checks } = checkLedgers({ databaseUrl: settings.databaseUrl, query });
  refusePending(checks, "the rebuild's Payload migrations");
  sweepSitePresentations({
    settings,
    query,
    runCommand,
    log,
    next:
      mode === "first"
        ? "This first rebuild stopped after Payload's migrations, before the gates and the heads. Every write of the sweep is idempotent: dispatch first-rebuild again with the census link, typed confirmation and fresh approval."
        : "This rebuild stopped after Payload's migrations, before the gates and the heads. Every write of the sweep is idempotent: rebuild again.",
  });
  log("Rebuild complete; the database is marked disposable.");
}

const STEPS = {
  preflight: ({ settings }) => preflight({ settings }),
  migrate: ({ settings, env }) => migrate({ settings, env }),
  gates: ({ settings, env }) =>
    gates({ settings, replayFingerprintFile: env.RELEASE_REPLAY_FINGERPRINT }),
  "record-heads": ({ settings }) => recordHeads({ settings }),
  "set-marker": ({ settings, env }) =>
    setEnvironmentMarker({
      settings,
      marker: env.RELEASE_MARKER,
      confirmation: env.RELEASE_CONFIRMATION,
    }),
  "first-rebuild": ({ settings, env }) =>
    rebuild({
      settings,
      mode: "first",
      signoff: env.RELEASE_CENSUS_SIGNOFF,
      confirmation: env.RELEASE_CONFIRMATION,
      env,
    }),
  "preview-rebuild": ({ settings, env }) =>
    rebuild({
      settings,
      mode: "disposable",
      confirmation: `rebuild ${settings.projectRef}`,
      env,
    }),
  "cms-role-passwords": ({ settings, env }) =>
    setCmsRolePasswords({ settings, env }),
  "replace-seeded-login-passwords": ({ settings, env }) =>
    repairSeededLoginPasswords({ settings, env }),
};

/**
 * Reviews M3 and N6: a hosted step stops, before it connects, unless the psql
 * it runs reports 16 or later; PGREQUIREAUTH, which every hosted libpq
 * connection takes, is ignored by an older libpq without a word. The check is
 * the shared one in scripts/lib/psql.mjs, which each builder also runs before
 * it starts psql on a hosted address. The release workflow installs Ubuntu's
 * postgresql-client (scripts/github/install-postgresql-client.sh) on
 * ubuntu-latest, whose image carries PostgreSQL 16.
 */
export function requirePsqlForHostedRelease({ psqlBin, run } = {}) {
  try {
    const overrides = {};

    if (psqlBin) {
      overrides.psqlBin = psqlBin;
    }

    if (run) {
      overrides.run = run;
    }

    requirePsqlHonoursRequireAuth({
      ...overrides,
      env: childEnvironment(),
    });
  } catch (error) {
    stop(error.message);
  }
}

export async function runStep(step, env = process.env) {
  const handler = STEPS[step];

  if (!handler) {
    stop(`Unknown step ${step}. Steps: ${Object.keys(STEPS).join(", ")}.`);
  }

  const settings = readReleaseSettings(env);
  assertTarget(settings);
  const ca = withDatabaseCaFile(settings);

  try {
    if (!isLoopbackDatabaseUrl(settings.databaseUrl)) {
      requirePsqlForHostedRelease();
    }

    return await handler({ settings: ca.settings, env });
  } finally {
    ca.remove();
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    await runStep(process.argv[2]);
  } catch (error) {
    console.error(`release-database: ${error.message}`);
    process.exitCode = 1;
  }
}
