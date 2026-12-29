import { spawnSync } from "node:child_process";

import nextEnv from "@next/env";

import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import { CMS_CATALOG_SQL, evaluateCmsCatalog } from "../lib/catalog-cms.mjs";
import { requireDisposableDatabase } from "../lib/environment-marker.mjs";
import { LOCAL_DATABASE_URL, LOCAL_PAYLOAD_SECRET } from "./lib/local-data.mjs";
import {
  CMS_MIGRATION_DATABASE_ENV_KEY,
  resolveCmsMigrationDatabaseUrl,
} from "./lib/migration-connection.mjs";
import { assertCmsMigrationTarget } from "./lib/migration-target.mjs";
import {
  assertPayloadRuntimeRequirements,
  getPayloadCliCommand,
} from "./lib/payload-runtime.mjs";
import { queryJson } from "./lib/postgres.mjs";
import { adminAppDir, repoRoot } from "./lib/paths.mjs";

const { loadEnvConfig } = nextEnv;

loadEnvConfig(repoRoot);

const args = process.argv.slice(2);

if (args.length === 0) {
  console.error(
    "Usage: node scripts/cms/run-payload-command.mjs <payload args...>",
  );
  process.exit(1);
}

let command;

try {
  assertPayloadRuntimeRequirements();
  command = await getPayloadCliCommand(args);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const MIGRATION_WRITE_COMMANDS = [
  "migrate",
  "migrate:down",
  "migrate:reset",
  "migrate:fresh",
  "migrate:refresh",
];

const isMigrationWrite = MIGRATION_WRITE_COMMANDS.includes(command);

// Review N3: only a migration and a status read are ever run against a hosted
// database (by the release job); every other command works on this machine's.
const runsOnHostedDatabase = isMigrationWrite || command === "migrate:status";

// Migrations run on the cms_owner connection; a status check may read through
// the run-time one. Payload's child process receives exactly one connection,
// as PAYLOAD_DATABASE_URI, and never the migration variable itself. Neither
// path falls back to the Core migration string (NA-04).
let databaseUrl;
let markerUrl;

try {
  ({ databaseUrl, markerUrl } =
    isMigrationWrite || command === "migrate:status"
      ? resolveCmsMigrationDatabaseUrl(process.env, {
          readOnly: !isMigrationWrite,
        })
      : {
          databaseUrl:
            process.env.PAYLOAD_DATABASE_URI?.trim() || LOCAL_DATABASE_URL,
        });
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "CMS connection preflight failed.",
  );
  process.exit(1);
}

const env = Object.fromEntries(
  Object.entries({
    ...process.env,
    NODE_ENV: process.env.NODE_ENV || "development",
    PAYLOAD_DATABASE_URI: databaseUrl,
    PAYLOAD_DISABLE_SCHEMA_PUSH: process.env.PAYLOAD_DISABLE_SCHEMA_PUSH || "1",
  }).filter(([key]) => key !== CMS_MIGRATION_DATABASE_ENV_KEY),
);

if (!env.PAYLOAD_SECRET && env.NODE_ENV !== "production") {
  env.PAYLOAD_SECRET = LOCAL_PAYLOAD_SECRET;
}

function assertNoPayloadDevMigrationMarker() {
  const table = queryJson(
    `
    SELECT json_build_object(
      'exists',
      to_regclass('cms.payload_migrations') IS NOT NULL
    )::text;
  `,
    { databaseUrl },
  );

  if (table?.exists !== true) {
    return;
  }

  const result = queryJson(
    `
    SELECT json_build_object(
      'hasMarker',
      EXISTS (
        SELECT 1
        FROM cms.payload_migrations
        WHERE batch = -1 AND name = 'dev'
      )
    )::text;
  `,
    { databaseUrl },
  );

  if (result?.hasMarker === true) {
    console.error(
      "error: Payload recorded a development schema-push marker in cms.payload_migrations. The local CMS workflow disables schema push so migrations remain deterministic. Run `bun run cms:local:reset` to realign the local database, or remove the local dev marker only after confirming the schema matches committed migrations.",
    );
    process.exit(1);
  }
}

// Review M2: every command handed an address that is not on this machine
// goes through the one hosted check (the project, the role, verify-full and
// the CA), not only a migration write. A status read with
// PAYLOAD_MIGRATION_DATABASE_URI set would otherwise use the cms_owner login
// unchecked.
const localDatabase = isLoopbackDatabaseUrl(databaseUrl);

if (!localDatabase && !runsOnHostedDatabase) {
  console.error(
    `payload ${command} works on a database on this machine, and PAYLOAD_DATABASE_URI names one that is not. Point PAYLOAD_DATABASE_URI at the local database (bun run cms:local:reset -- --force-env writes the local values).`,
  );
  process.exit(1);
}

if (isMigrationWrite || !localDatabase) {
  try {
    assertCmsMigrationTarget({
      databaseUrl,
      supabaseUrl: env.NEXT_PUBLIC_SUPABASE_URL,
      approvedProjectRef: env.CMS_HOSTED_MIGRATION_REF,
      environment: env,
    });

    if (command === "migrate") {
      assertNoPayloadDevMigrationMarker();
    }

    // Plan 7.5: rolling migrations back or resetting them runs only on a
    // database marked disposable. The marker is read without the cms_owner
    // session role, which cannot read `platform` (council round 2, A7c).
    if (isMigrationWrite && command !== "migrate") {
      requireDisposableDatabase({
        databaseUrl: markerUrl,
        action: `run payload ${command} on`,
      });
    }
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "CMS migration preflight failed.",
    );
    process.exit(1);
  }
}

const result = spawnSync(
  "bun",
  ["run", "--cwd", adminAppDir, "payload", ...args],
  {
    cwd: repoRoot,
    env,
    shell: false,
    stdio: "inherit",
  },
);

if (result.error) {
  console.error(`error: Failed to run Payload CLI: ${result.error.message}`);
  process.exit(1);
}

if (
  result.status === 0 &&
  ["migrate", "migrate:fresh", "migrate:refresh"].includes(command) &&
  !args.some((arg) => arg === "--help" || arg === "-h")
) {
  try {
    const rows = queryJson(CMS_CATALOG_SQL, { databaseUrl });

    if (!Array.isArray(rows)) {
      throw new TypeError("The CMS catalog query returned no answer");
    }

    const failures = evaluateCmsCatalog(rows, true);

    for (const failure of failures) {
      console.error(`${failure.code} ${failure.table}: ${failure.detail}`);
    }

    if (failures.length > 0) {
      throw new Error("CMS catalog gate failed");
    }

    console.error(
      `PASS: CMS catalog gate checked ${rows.filter((row) => row.kind === "table").length} tables.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "CMS catalog gate failed",
    );
    console.error("Payload has already saved its changes.");
    process.exit(1);
  }
}

process.exit(result.status ?? 1);
