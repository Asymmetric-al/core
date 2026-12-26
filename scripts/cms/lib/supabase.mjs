import fs from "node:fs";
import path from "node:path";

import { requireDisposableDatabase } from "../../lib/environment-marker.mjs";
import { captureCommand, commandExists, runCommand } from "./process.mjs";
import { parseSupabaseStatusOutput } from "./env.mjs";
import { repoRoot } from "./paths.mjs";
import {
  executeSql,
  getLocalDatabaseUrl,
  queryJson,
  runPsqlFile,
} from "./postgres.mjs";

const supabaseDir = path.join(repoRoot, "supabase");
const migrationsDir = path.join(supabaseDir, "migrations");
const seedSqlPath = path.join(supabaseDir, "seed.sql");
const baseMigrationFile = "20250101000000_init_schema.sql";

function getTimestampedMigrationFiles() {
  return fs
    .readdirSync(migrationsDir)
    .filter((fileName) => /^\d{14}_.+\.sql$/.test(fileName))
    .sort();
}

function migrationVersion(fileName) {
  return fileName.slice(0, 14);
}

export function withStagedResetFiles(stagingRoot, files, reset) {
  fs.mkdirSync(stagingRoot, { recursive: true });
  const stagingDir = fs.mkdtempSync(path.join(stagingRoot, "cms-local-reset-"));

  const staged = [];

  try {
    for (const from of files) {
      const to = path.join(stagingDir, path.basename(from));
      fs.renameSync(from, to);
      staged.push({ from, to });
    }

    reset();
  } finally {
    for (const { from, to } of staged.reverse()) {
      fs.renameSync(to, from);
    }

    fs.rmdirSync(stagingDir);
  }
}

function ensureMigrationLedger() {
  executeSql(`
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;
    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
      version text PRIMARY KEY,
      statements text[],
      name text
    );
  `);
}

function recordMigrationVersion(fileName) {
  const version = migrationVersion(fileName);
  const name = fileName.replace(/\.sql$/, "").slice(15);
  executeSql(`
    INSERT INTO supabase_migrations.schema_migrations (version, name)
    VALUES ('${version}', '${name.replaceAll("'", "''")}')
    ON CONFLICT (version) DO NOTHING;
  `);
}

function hasAppliedMigration(fileName) {
  const result = queryJson(`
    SELECT json_build_object(
      'applied',
      EXISTS (
        SELECT 1
        FROM supabase_migrations.schema_migrations
        WHERE version = '${migrationVersion(fileName)}'
      )
    )::text;
  `);

  return result?.applied === true;
}

function applyMigrationFile(fileName) {
  const filePath = path.join(migrationsDir, fileName);
  process.stdout.write(`[info] applying local migration ${fileName}\n`);
  runPsqlFile(filePath);
  recordMigrationVersion(fileName);
}

export function pushLocalSupabaseMigrations() {
  ensureMigrationLedger();

  for (const fileName of getTimestampedMigrationFiles()) {
    if (hasAppliedMigration(fileName)) {
      continue;
    }

    applyMigrationFile(fileName);
  }
}

export function assertLocalPrerequisites() {
  const missing = [];

  for (const command of ["bun", "docker"]) {
    if (!commandExists(command)) {
      missing.push(command);
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing local CMS prerequisite command(s): ${missing.join(", ")}. Install/start Docker and Bun before running local CMS setup.`,
    );
  }
}

export function getSupabaseStatusEnv() {
  const envResult = captureCommand(
    "bun",
    ["run", "supabase", "--", "status", "--output", "env"],
    { cwd: repoRoot },
  );

  if (envResult.ok) {
    return parseSupabaseStatusOutput(envResult.stdout);
  }

  const textResult = captureCommand(
    "bun",
    ["run", "supabase", "--", "status"],
    { cwd: repoRoot },
  );

  if (textResult.ok) {
    return parseSupabaseStatusOutput(textResult.stdout);
  }

  return null;
}

export function ensureSupabaseRunning() {
  const current = getSupabaseStatusEnv();

  if (current) {
    process.stdout.write("[ok] local Supabase already running\n");

    return current;
  }

  runCommand(
    "start local Supabase",
    "bun",
    ["run", "supabase", "--", "start"],
    {
      cwd: repoRoot,
    },
  );

  const started = getSupabaseStatusEnv();

  if (!started) {
    throw new Error(
      "Supabase start completed but status could not be read. Run `bun run supabase -- status --debug` for details.",
    );
  }

  process.stdout.write("[ok] local Supabase running\n");

  return started;
}

export function resetLocalSupabase() {
  // Plan 7.5: reset only databases marked disposable, both the one this
  // workflow writes and the local stack the CLI resets.
  const targets = new Set([
    getLocalDatabaseUrl(),
    getSupabaseStatusEnv()?.DB_URL,
  ]);

  for (const databaseUrl of targets) {
    if (databaseUrl) {
      requireDisposableDatabase({ databaseUrl, action: "reset" });
    }
  }

  const files = getTimestampedMigrationFiles()
    .filter((fileName) => fileName !== baseMigrationFile)
    .map((fileName) => path.join(migrationsDir, fileName));

  if (fs.existsSync(seedSqlPath)) {
    files.push(seedSqlPath);
  }

  withStagedResetFiles(path.join(repoRoot, ".tmp"), files, () => {
    runCommand(
      "reset local Supabase database with base migration",
      "bun",
      ["run", "supabase", "--", "db", "reset", "--local"],
      { cwd: repoRoot },
    );
  });

  pushLocalSupabaseMigrations();
  process.stdout.write("[info] applying local public seed\n");
  runPsqlFile(seedSqlPath);
}
