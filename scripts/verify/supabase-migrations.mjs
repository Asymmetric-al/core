import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  DATABASE_LOCALE_PROBE,
  databaseLocaleProblem,
} from "../lib/database-locale.mjs";
import {
  INSTALLED_ROUTINES_SQL,
  writeRoutineReport,
} from "../lib/installed-routines.mjs";
import { INVALID_INDEX_PROBE } from "../lib/invalid-indexes.mjs";
import { stripCommentsAndLiteralsFromSql } from "../lib/migration-sql.mjs";
import { buildPostgresUpgradeProbe } from "../lib/postgres-upgrade-preflight.mjs";
import {
  isLoopbackDatabaseUrl,
  runPsqlQuery,
  spawnPsql,
} from "../lib/psql.mjs";
import {
  AUTHENTICATED_DEFINERS,
  POSTED_IMMUTABILITY_SCAN_LIMIT,
  buildPostedImmutabilityProbe,
  formatTenantRlsCatalogSummary,
  runTenantRlsCatalogGate,
} from "./tenant-rls-catalog.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const __dirname = import.meta.dirname;
const repoRoot = path.resolve(__dirname, "..", "..");
const foundationMigration = "20260214090000_foundation_1_schema.sql";

// `--hosted-defaults` replays the chain as hosted Supabase applies it: with the
// default privileges the platform gives `postgres` in `public` before any
// migration (scripts/sql/hosted-default-privileges.sql). The release job's
// fingerprint gate compares a hosted database with this replay (WP1.6). Any
// other argument is refused, so a misspelt flag never replays without them.
const HOSTED_DEFAULTS = "scripts/sql/hosted-default-privileges.sql";
export const HOSTED_ROLE = "supabase_hosted_postgres";
const NOSUPERUSER_CUTOVER_MIGRATION = "20261117084109_cms_database_roles.sql";

const HOSTED_CURRENT_USER_POSTGRES_EXCEPTIONS = new Set([
  "20261216010200_n5_2_one_clock.sql",
  "20261216010300_n5_2_resume_website_only.sql",
]);

const HOSTED_REASSIGN_BEFORE = new Set([
  "20261216010200_n5_2_one_clock.sql",
  "20261216010300_n5_2_resume_website_only.sql",
  "20270104010000_n5_2_pr3_held_payment.sql",
]);

const ALLOWED_ARGS = new Set(["--hosted-defaults", "--nosuperuser"]);

function quoteReplayArgument(value) {
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "''")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r");

  return `'${escaped}'`;
}

function buildReplayInput(migrationsRoot, files) {
  return files
    .map((file) => {
      const absolute = path
        .join(migrationsRoot, file)
        .split(path.sep)
        .join("/");

      return [
        `\\echo ${quoteReplayArgument(`==> apply ${file}`)}`,
        `\\i ${quoteReplayArgument(absolute)}`,
        "RESET ROLE;",
        "DISCARD ALL;",
        "",
      ].join("\n");
    })
    .join("");
}

export const EMPTY_TARGET_PROBE = [
  "-- migration-target-empty-probe:v1",
  "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public');",
].join("\n");

export function nonEmptyTargetProblem(answer) {
  const value = answer.trim();

  if (value === "f") {
    return null;
  }

  if (value === "t") {
    return "Refusing to run migration verification: the target database already has tables in its public schema. The verifier replays every migration from an empty database, so on this one it would fail part-way or change data you use (the shared local Supabase stack at 127.0.0.1:54322 is such a database). Point DATABASE_URL at a new, empty database.";
  }

  return `Could not tell whether the target database is empty: the probe answered ${JSON.stringify(value.slice(0, 80))}.`;
}

export function buildHostedRoleUrl(baseUrl, role, password) {
  const url = new URL(baseUrl instanceof URL ? baseUrl.href : baseUrl);
  url.username = role;
  url.password = password;
  url.searchParams.delete("password");

  return url.href;
}

export function buildHostedRoleSetupStatement(role, password) {
  const escaped = password.replaceAll("'", "''");

  return [
    "BEGIN;",
    "DO $$",
    "BEGIN",
    `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN`,
    `    CREATE ROLE ${role} LOGIN NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS INHERIT PASSWORD '${escaped}';`,
    "  ELSE",
    `    ALTER ROLE ${role} LOGIN NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS INHERIT PASSWORD '${escaped}';`,
    "  END IF;",
    "END",
    "$$;",
    `GRANT pg_read_all_data, pg_write_all_data, pg_signal_backend TO ${role};`,
    `GRANT postgres TO ${role} WITH INHERIT TRUE, SET TRUE;`,
    `GRANT tenant_guard TO ${role} WITH INHERIT FALSE, SET TRUE;`,
    `ALTER SCHEMA public OWNER TO ${role};`,
    "COMMIT;",
  ].join("\n");
}

function hostedSessionsGone(role) {
  return [
    "DO $$",
    "DECLARE",
    "  deadline TIMESTAMPTZ := clock_timestamp() + INTERVAL '60 seconds';",
    "BEGIN",
    `  WHILE EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename = '${role}') LOOP`,
    "    IF clock_timestamp() > deadline THEN",
    `      RAISE EXCEPTION 'a session of ${role} is still open after 60 seconds';`,
    "    END IF;",
    "    PERFORM pg_sleep(0.02);",
    "    PERFORM pg_stat_clear_snapshot();",
    "  END LOOP;",
    "END",
    "$$;",
  ];
}

export function buildHostedReassignStatement(role) {
  return [
    ...hostedSessionsGone(role),
    `REASSIGN OWNED BY ${role} TO postgres;`,
    `ALTER SCHEMA public OWNER TO ${role};`,
    "",
  ].join("\n");
}

export function buildHostedRoleCleanupStatement(role) {
  return [
    ...hostedSessionsGone(role),
    "DO $$",
    "BEGIN",
    `  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN`,
    `    REASSIGN OWNED BY ${role} TO postgres;`,
    `    DROP OWNED BY ${role};`,
    `    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tenant_guard') THEN`,
    `      REVOKE tenant_guard FROM ${role};`,
    "    END IF;",
    `    REVOKE postgres FROM ${role};`,
    `    REVOKE pg_read_all_data, pg_write_all_data, pg_signal_backend FROM ${role};`,
    `    DROP ROLE ${role};`,
    "  END IF;",
    "END",
    "$$;",
  ].join("\n");
}

export function runNosuperuserReplay({
  databaseUrl,
  hostedDatabaseUrl,
  hostedPassword,
  postCutover,
  migrationsRoot,
  role = HOSTED_ROLE,
  runStatement,
  log = console.log,
  error = console.error,
}) {
  let replayStatus = 0;
  let cleanupStatus = 0;

  try {
    log(`==> provision ${role} (NOSUPERUSER) for post-WP1 migration replay`);

    const provision = runStatement({
      databaseUrl,
      args: ["-v", "ON_ERROR_STOP=1"],
      input: buildHostedRoleSetupStatement(role, hostedPassword),
    });

    if (provision.error) {
      error(`error: Failed to provision ${role}: ${provision.error.message}`);
      replayStatus = 1;
    } else if (provision.status !== 0) {
      replayStatus = provision.status ?? 1;
    }

    if (replayStatus === 0) {
      for (const fileName of postCutover) {
        const migrationPath = path.join(migrationsRoot, fileName);

        if (HOSTED_REASSIGN_BEFORE.has(fileName)) {
          const reassign = runStatement({
            databaseUrl,
            args: ["-v", "ON_ERROR_STOP=1"],
            input: buildHostedReassignStatement(role),
          });

          if (reassign.error) {
            error(
              `error: Failed to reassign objects before ${fileName}: ${reassign.error.message}`,
            );
            replayStatus = 1;
            break;
          }

          if (reassign.status !== 0) {
            replayStatus = reassign.status ?? 1;
            break;
          }
        }

        const runAsPostgres =
          HOSTED_CURRENT_USER_POSTGRES_EXCEPTIONS.has(fileName);

        log(
          `==> apply ${fileName} (as ${runAsPostgres ? "postgres [current_user=postgres exception]" : role})`,
        );

        const result = runStatement({
          databaseUrl: runAsPostgres ? databaseUrl : hostedDatabaseUrl,
          args: ["-v", "ON_ERROR_STOP=1", "-f", migrationPath],
        });

        if (result.error) {
          error(`error: Failed to apply ${fileName}: ${result.error.message}`);
          replayStatus = 1;
          break;
        }

        if (result.status !== 0) {
          replayStatus = result.status ?? 1;
          break;
        }
      }
    }
  } finally {
    const cleanupResult = runStatement({
      databaseUrl,
      args: ["-v", "ON_ERROR_STOP=1"],
      input: buildHostedRoleCleanupStatement(role),
    });

    if (cleanupResult.error) {
      error(
        `error: Failed to clean up ${role}: ${cleanupResult.error.message}`,
      );
      cleanupStatus = 1;
    } else if (cleanupResult.status !== 0) {
      error(
        `error: Failed to clean up ${role} (exit ${cleanupResult.status ?? 1}).`,
      );
      cleanupStatus = cleanupResult.status ?? 1;
    }
  }

  return replayStatus === 0 ? cleanupStatus : replayStatus;
}

function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const psqlBin = process.env.PSQL_BIN?.trim() || "psql";
  const cliArgs = process.argv.slice(2);
  const unknownArgs = cliArgs.filter((arg) => !ALLOWED_ARGS.has(arg));

  if (unknownArgs.length > 0) {
    console.error(
      `error: Unknown argument ${unknownArgs.join(" ")}. Supported arguments are --hosted-defaults and --nosuperuser.`,
    );
    process.exit(1);
  }

  const hostedDefaults = cliArgs.includes("--hosted-defaults");
  const nosuperuser = cliArgs.includes("--nosuperuser");

  if (!databaseUrl) {
    console.error(
      "error: Missing DATABASE_URL. Point it at a disposable local Postgres database before running this verifier.",
    );
    process.exit(1);
  }

  let parsedDatabaseUrl;

  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    console.error("error: DATABASE_URL is not a valid Postgres URL.");
    process.exit(1);
  }

  if (!isLoopbackDatabaseUrl(parsedDatabaseUrl.href)) {
    console.error(
      "error: Refusing to run migration verification against a non-local host. Use a disposable localhost database; the required field-policy census has the same local-only contract.",
    );
    process.exit(1);
  }

  // Every psql below runs through psqlConnection: the URL is the whole target,
  // so an ambient PGHOSTADDR, PGHOST, PGSERVICE or PGOPTIONS cannot redirect
  // it, and the password travels in PGPASSWORD, not in the arguments.
  function runPsql(label, args, input, targetUrl = databaseUrl) {
    console.log(`==> ${label}`);

    const result = spawnPsql({
      databaseUrl: targetUrl,
      args,
      input,
      psqlBin,
      cwd: repoRoot,
    });

    if (result.error) {
      if (result.error.code === "EPIPE" && result.status) {
        process.exit(result.status);
      }

      console.error(`error: Failed to run psql: ${result.error.message}`);
      process.exit(1);
    }

    if (result.status !== 0) {
      process.exit(result.status ?? 1);
    }
  }

  for (const [probe, problemOf, property] of [
    [EMPTY_TARGET_PROBE, nonEmptyTargetProblem, "is empty"],
    [DATABASE_LOCALE_PROBE, databaseLocaleProblem, "was created like hosted"],
  ]) {
    let targetProblem;

    try {
      targetProblem = problemOf(
        runPsqlQuery({
          databaseUrl,
          sql: probe,
          psqlBin,
          cwd: repoRoot,
        }),
      );
    } catch (error) {
      targetProblem = `Could not check that the target database ${property}: ${error instanceof Error ? error.message : error}`;
    }

    if (targetProblem) {
      console.error(`error: ${targetProblem}`);
      process.exit(1);
    }
  }

  const bootstrapPath = path.join(
    repoRoot,
    "scripts",
    "sql",
    "supabase-compat-bootstrap.sql",
  );

  const migrationsRoot = path.join(repoRoot, "supabase", "migrations");

  const migrationFiles = readdirSync(migrationsRoot)
    .filter((fileName) => /^\d{14}_.+\.sql$/.test(fileName))
    .sort();

  for (const file of migrationFiles) {
    const sql = readFileSync(path.join(migrationsRoot, file), "utf-8");

    if (
      sql.includes("\\") &&
      stripCommentsAndLiteralsFromSql(sql).includes("\\")
    ) {
      console.error(`error: Refusing a psql meta-command in ${file}.`);
      process.exit(1);
    }
  }

  runPsql("bootstrap Supabase compatibility schemas", [
    "-v",
    "ON_ERROR_STOP=1",
    "-f",
    bootstrapPath,
  ]);

  if (hostedDefaults) {
    runPsql(`apply hosted Supabase default privileges (${HOSTED_DEFAULTS})`, [
      "-v",
      "ON_ERROR_STOP=1",
      "-f",
      path.join(repoRoot, HOSTED_DEFAULTS),
    ]);
  }

  const lastIsolated = nosuperuser
    ? NOSUPERUSER_CUTOVER_MIGRATION
    : foundationMigration;

  const isolated = migrationFiles.filter((file) => file <= lastIsolated);
  const remaining = migrationFiles.slice(isolated.length);

  for (const fileName of isolated) {
    const migrationPath = path.join(migrationsRoot, fileName);
    const args = ["-v", "ON_ERROR_STOP=1", "-f", migrationPath];

    if (fileName === foundationMigration) {
      args.unshift("--single-transaction");
    }

    runPsql(`apply ${fileName}`, args);
  }

  if (nosuperuser) {
    const hostedPassword = randomBytes(24).toString("hex");

    const hostedDatabaseUrl = buildHostedRoleUrl(
      parsedDatabaseUrl,
      HOSTED_ROLE,
      hostedPassword,
    );

    const replayStatus = runNosuperuserReplay({
      databaseUrl,
      hostedDatabaseUrl,
      hostedPassword,
      postCutover: remaining,
      migrationsRoot,
      runStatement: ({ databaseUrl: targetUrl, args, input }) =>
        spawnPsql({
          databaseUrl: targetUrl,
          args,
          input,
          psqlBin,
          cwd: repoRoot,
        }),
    });

    if (replayStatus !== 0) {
      process.exit(replayStatus);
    }
  } else if (remaining.length > 0) {
    runPsql(
      "replay migrations after the foundation",
      ["-v", "ON_ERROR_STOP=1"],
      buildReplayInput(migrationsRoot, remaining),
    );
  }

  runPsql(
    "verify PostgreSQL upgrade preflight detects mixed-case callers",
    ["-v", "ON_ERROR_STOP=1"],
    buildPostgresUpgradeProbe(),
  );

  runPsql(
    "verify no index is left invalid",
    ["-v", "ON_ERROR_STOP=1"],
    INVALID_INDEX_PROBE,
  );

  console.log("==> verify reviewed field-policy census");

  const censusResult = spawnSync(
    process.execPath,
    [path.join(repoRoot, "scripts/verify/field-policy-census.mjs")],
    { cwd: repoRoot, env: process.env, stdio: "inherit", shell: false },
  );

  if (censusResult.error) {
    console.error(
      `error: Failed to run field-policy census: ${censusResult.error.message}`,
    );
    process.exit(1);
  }

  if (censusResult.status !== 0) {
    process.exit(censusResult.status ?? 1);
  }

  console.log("==> verify tenant RLS catalog gate");
  let catalogGate;

  try {
    catalogGate = runTenantRlsCatalogGate({
      databaseUrl,
      psqlBin,
      authenticatedDefiners: AUTHENTICATED_DEFINERS,
    });
  } catch (error) {
    console.error(`error: tenant RLS catalog gate: ${error.message}`);
    process.exit(1);
  }

  if (!catalogGate.ok) {
    for (const { code, table, function: fn, detail } of catalogGate.failures) {
      console.error(`${code} ${table ?? fn ?? "-"}: ${detail}`);
    }

    console.error(
      "error: tenant RLS catalog gate failed. See docs/security/tenant-guard.md#ci-gates.",
    );
    process.exit(1);
  }

  console.log(formatTenantRlsCatalogSummary(catalogGate));
  console.log(POSTED_IMMUTABILITY_SCAN_LIMIT);

  runPsql(
    "verify owner cannot mutate or truncate posted tables in origin or replica mode",
    ["-v", "ON_ERROR_STOP=1"],
    buildPostedImmutabilityProbe(),
  );

  const report = process.env.MIGRATION_ROUTINE_REPORT_DIR?.trim();

  if (report) {
    const result = runPsqlQuery({
      databaseUrl,
      psqlBin,
      cwd: repoRoot,
      sql: INSTALLED_ROUTINES_SQL,
    });

    const rows = result
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    writeRoutineReport(report, rows);
    console.log(`Wrote ${rows.length} installed routine definitions.`);
  }

  console.log(`Verified ${migrationFiles.length} forward Supabase migrations.`);
}

if (invokedDirectly(import.meta.url)) {
  main();
}
