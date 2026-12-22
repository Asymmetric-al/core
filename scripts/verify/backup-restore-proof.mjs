#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  POSTGRES_IMAGE as CI_POSTGRES_IMAGE,
  postgresRunArgs,
} from "../api-contract/stack.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { isLoopbackDatabaseUrl, psqlConnection } from "../lib/psql.mjs";
import { readAppliedMigrations } from "../release/lib/ledgers.mjs";
import { queryJson } from "../release/lib/postgres.mjs";
import {
  EXCLUDED_SCHEMA_PATTERN,
  buildFingerprint,
  captureFingerprint,
  diffFingerprints,
  formatFingerprintDiff,
} from "../release/schema-fingerprint.mjs";

const POSTGRES_IMAGE =
  "postgres:17.11-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24";

const DATABASE_NAME = "asym_phase11_restore";
const CONTAINER_DUMP_PATH = "/tmp/phase11-restore.dump";

const POSTGRES_SCHEMA_PATTERN = "^(pg_|information_schema$)";

const ROW_COUNTS_SQL = `
SET row_security = off;
SELECT coalesce(json_object_agg(name, held ORDER BY name), '{}'::json)::text
FROM (
  SELECT n.nspname || '.' || c.relname AS name,
    (xpath('/row/held/text()', query_to_xml(
      format('SELECT count(*) AS held FROM %I.%I', n.nspname, c.relname),
      false, true, '')))[1]::text::bigint AS held
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '${POSTGRES_SCHEMA_PATTERN}'
) AS counted;`;

const OWNER_ONLY_ACCESS_SQL = `
SELECT coalesce(json_agg(key), '[]'::json)::text
FROM (
  SELECT 'schema ' || nspname AS key FROM pg_namespace
  WHERE nspacl = acldefault('n', nspowner)
  UNION ALL
  SELECT 'relation ' || n.nspname || '.' || c.relname
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relacl =
    acldefault((CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner)
) AS spelled_out;`;

const SERVER_SQL = `
WITH this AS (SELECT * FROM pg_database WHERE datname = current_database())
SELECT json_agg(json_build_array(key, def))::text
FROM (
  SELECT 'extension ' || extname, json_build_object(
    'version', extversion, 'schema', extnamespace::regnamespace)::text
  FROM pg_extension
  UNION ALL
  SELECT 'event trigger ' || evtname, json_build_object(
    'event', evtevent, 'function', evtfoid::regprocedure,
    'enabled', evtenabled, 'tags', evttags)::text
  FROM pg_event_trigger
  UNION ALL
  SELECT 'role ' || rolname,
    (to_jsonb(r) - ARRAY['oid', 'rolpassword', 'rolconfig'])::text
  FROM pg_roles r WHERE rolname !~ '^pg_'
  UNION ALL
  SELECT format('membership of %s in %s, granted by %s',
      member::regrole, roleid::regrole, grantor::regrole),
    json_build_object('admin', admin_option, 'inherit', inherit_option,
      'set', set_option)::text
  FROM pg_auth_members
  UNION ALL
  SELECT format('settings of %s in %s',
      CASE setrole WHEN 0 THEN 'every role' ELSE setrole::regrole::text END,
      CASE setdatabase WHEN 0 THEN 'every database' ELSE 'this database' END),
    setconfig::text
  FROM pg_db_role_setting
  WHERE setdatabase = 0 OR setdatabase = (SELECT oid FROM this)
  UNION ALL
  SELECT 'database', json_build_object('owner', datdba::regrole,
    'acl', nullif(datacl, acldefault('d', datdba)))::text
  FROM this
) AS items(key, def);`;

const ROLES_WITHOUT_PASSWORD_SQL = `
SELECT coalesce(json_agg(rolname ORDER BY rolname), '[]'::json)::text
FROM pg_authid WHERE rolcanlogin AND rolpassword IS NULL;`;

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

function runInherited(command, args) {
  execFileSync(command, args, {
    stdio: ["ignore", "inherit", "inherit"],
  });
}

function safeName(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function dockerExec(container, args, options = {}) {
  return run("docker", ["exec", container, ...args], options);
}

function waitForPostgres(container) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      dockerExec(container, [
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        DATABASE_NAME,
      ]);

      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }

  throw new Error(`Timed out waiting for ${container}`);
}

async function stopIfInterrupted(signal) {
  await setImmediate();
  signal?.throwIfAborted();
}

function withFile(file, flags, work) {
  const descriptor = openSync(file, flags);

  try {
    work(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function dumpDatabase(databaseUrl) {
  if (!isLoopbackDatabaseUrl(databaseUrl)) {
    throw new Error(
      "The restore rehearsal takes a database on this machine only.",
    );
  }

  const { connection, env } = psqlConnection(databaseUrl);
  const directory = mkdtempSync(path.join(os.tmpdir(), "asym-rehearsal-"));
  const file = path.join(directory, "database.dump");

  const dump = (args, stdout) =>
    run(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "host",
        "-e",
        "PGPASSWORD",
        CI_POSTGRES_IMAGE,
        ...args,
      ],
      { env, stdio: ["ignore", stdout, "pipe"] },
    );

  const remove = () => rmSync(directory, { recursive: true, force: true });

  try {
    withFile(file, "w", (descriptor) => {
      dump(["pg_dump", "--format=custom", connection], descriptor);
    });

    const roles = dump(
      [
        "pg_dumpall",
        "--roles-only",
        "--no-role-passwords",
        "--dbname",
        connection,
      ],
      "pipe",
    );

    return {
      file,
      roles,
      database: decodeURIComponent(new URL(databaseUrl).pathname.slice(1)),
      remove,
    };
  } catch (error) {
    remove();
    throw error;
  }
}

export async function restoreIntoNewServer(
  { file, roles, database },
  { signal } = {},
) {
  const container = safeName("asym-rehearsal-target");
  const password = randomBytes(24).toString("hex");
  const stop = () => run("docker", ["rm", "-f", "-v", container]);
  const login = ["-U", "postgres", "-d", DATABASE_NAME];

  try {
    run(
      "docker",
      postgresRunArgs({
        name: container,
        network: "bridge",
        pgPort: 0,
        database: DATABASE_NAME,
      }),
      { env: { ...process.env, POSTGRES_PASSWORD: password } },
    );
    await stopIfInterrupted(signal);
    waitForPostgres(container);
    await stopIfInterrupted(signal);
    run(
      "docker",
      [
        "exec",
        "-i",
        container,
        "psql",
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        ...login,
      ],
      {
        input: roles.replace(/^CREATE ROLE postgres;$/m, ""),
        stdio: ["pipe", "ignore", "pipe"],
      },
    );
    withFile(file, "r", (descriptor) => {
      run(
        "docker",
        [
          "exec",
          "-i",
          container,
          "pg_restore",
          "--exit-on-error",
          "--clean",
          "--if-exists",
          "--create",
          ...login,
        ],
        { stdio: [descriptor, "ignore", "pipe"] },
      );
    });

    await stopIfInterrupted(signal);

    const address = run("docker", ["port", container, "5432/tcp"]).trim();

    return {
      url: `postgresql://postgres:${password}@${address}/${encodeURIComponent(database)}`,
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}

const EXPRESSION_TOKEN = /'(?:[^']|'')*'|"(?:[^"]|"")*"|\w+|\s+|[^]/g;

const isOperator = (item) => item === "AND" || item === "OR";

function writeGroup(group) {
  const solid = group.filter(
    (item) => typeof item !== "string" || item.trim() !== "",
  );

  return group
    .map((item) => {
      if (typeof item === "string") {
        return item;
      }

      const [operator, ...others] = new Set(item.filter(isOperator));
      const at = solid.indexOf(item);

      const beside = [solid[at - 1], solid[at + 1]].filter(
        (neighbour) => neighbour !== undefined,
      );

      const sameRun =
        operator !== undefined &&
        others.length === 0 &&
        beside.length > 0 &&
        beside.every((neighbour) => neighbour === operator);

      return sameRun ? writeGroup(item) : `(${writeGroup(item)})`;
    })
    .join("");
}

export function flattenBracketedRuns(expression) {
  const open = [[]];

  for (const [token] of expression.matchAll(EXPRESSION_TOKEN)) {
    if (token === "(") {
      open.push([]);
    } else if (token === ")" && open.length > 1) {
      const group = open.pop();
      open.at(-1).push(group);
    } else {
      open.at(-1).push(token);
    }
  }

  return open.length === 1 ? writeGroup(open[0]) : expression;
}

function comparableDefinition(key, definition, ownerOnly) {
  if (key.startsWith("function ")) {
    return definition;
  }

  if (!definition.startsWith("{")) {
    return flattenBracketedRuns(definition);
  }

  const parsed = JSON.parse(definition);

  if (ownerOnly.has(key)) {
    parsed.acl = null;
  }

  parsed.roles?.sort();

  return JSON.stringify(parsed, (_name, value) =>
    typeof value === "string" ? flattenBracketedRuns(value) : value,
  );
}

function readDatabase(databaseUrl) {
  const read = (label, sql) => queryJson({ databaseUrl, sql, label });

  const ownerOnly = new Set(
    read("read the access lists", OWNER_ONLY_ACCESS_SQL),
  );

  const { entries } = captureFingerprint({
    databaseUrl,
    query: ({ sql, ...rest }) =>
      queryJson({
        ...rest,
        sql: sql.replaceAll(EXCLUDED_SCHEMA_PATTERN, POSTGRES_SCHEMA_PATTERN),
      }),
  });

  return {
    schema: buildFingerprint([
      ...entries.map(([key, definition]) => [
        key,
        comparableDefinition(key, definition, ownerOnly),
      ]),
      ...read("read the roles and the extensions", SERVER_SQL),
    ]),
    migrations: readAppliedMigrations({ databaseUrl }),
    rows: new Map(
      Object.entries(read("count the rows of each table", ROW_COUNTS_SQL)),
    ),
  };
}

function migrationProblems(label, source, restored) {
  return [
    ["the source", source, new Set(restored)],
    ["the restored copy", restored, new Set(source)],
  ].flatMap(([side, applied, others]) => {
    const only = applied.filter((name) => !others.has(name));

    return only.length > 0
      ? [`${label} migrations only in ${side}: ${only.join(", ")}`]
      : [];
  });
}

const heldBy = (held) =>
  held === undefined ? "no table" : `${held} ${held === 1 ? "row" : "rows"}`;

function rowProblems(source, restored) {
  return [...new Set([...source.keys(), ...restored.keys()])].flatMap(
    (table) => {
      const before = source.get(table);
      const after = restored.get(table);

      return before === after
        ? []
        : [
            `${table}: ${heldBy(before)} in the source, ${after ?? "no table"} in the restored copy`,
          ];
    },
  );
}

const headOf = (applied) => ({
  head: applied.at(-1) ?? null,
  applied: applied.length,
});

export function compareRestoredDatabase({ source, restored }) {
  const before = readDatabase(source);
  const after = readDatabase(restored);
  const { supabase, payload } = before.migrations;

  if (supabase.length + payload.length === 0) {
    throw new Error(
      "The source database records no applied migration, so a restore of it proves nothing.",
    );
  }

  const schema = diffFingerprints(before.schema, after.schema);

  const problems = [
    ...(schema.equal
      ? []
      : [
          formatFingerprintDiff(schema, {
            expectedLabel: "the source",
            actualLabel: "the restored copy",
          }),
        ]),
    ...migrationProblems("Supabase", supabase, after.migrations.supabase),
    ...migrationProblems("Payload", payload, after.migrations.payload),
    ...rowProblems(before.rows, after.rows),
  ];

  return {
    status: problems.length === 0 ? "passed" : "failed",
    problems,
    schemaObjects: before.schema.count,
    heads: { supabase: headOf(supabase), payload: headOf(payload) },
    tables: before.rows.size,
    rows: [...before.rows.values()].reduce((sum, held) => sum + held, 0),
    rolesWithoutPassword: queryJson({
      databaseUrl: restored,
      sql: ROLES_WITHOUT_PASSWORD_SQL,
      label: "list the roles without a password",
    }),
  };
}

export async function rehearseRestore(databaseUrl, { signal } = {}) {
  const dump = dumpDatabase(databaseUrl);

  try {
    await stopIfInterrupted(signal);
    const server = await restoreIntoNewServer(dump, { signal });

    try {
      return compareRestoredDatabase({
        source: databaseUrl,
        restored: server.url,
      });
    } finally {
      server.stop();
    }
  } finally {
    dump.remove();
  }
}

const formatHead = ({ head, applied }) =>
  head === null ? "none recorded" : `${head} (${applied} applied)`;

export function formatRestoreRehearsal(outcome) {
  return [
    "# Restore rehearsal with Core's schema",
    "",
    `Status: ${outcome.status.toUpperCase()}`,
    `Postgres image: ${CI_POSTGRES_IMAGE}`,
    "Scope: a dump of a database on this machine, restored into a new container. This is not the hosted rehearsal: it says nothing about a hosted project, its backups, its stored files or its Auth settings.",
    "Not compared: the values in the rows, sequence positions, passwords, comments, the options of publications and collations, and rarer kinds of object such as rules, extended statistics and foreign servers.",
    `Schema objects, roles and extensions compared: ${outcome.schemaObjects}`,
    `Supabase migration head: ${formatHead(outcome.heads.supabase)}`,
    `Payload migration head: ${formatHead(outcome.heads.payload)}`,
    `Tables compared: ${outcome.tables} (${outcome.rows} rows)`,
    `Custom roles that need a new password: ${outcome.rolesWithoutPassword.join(", ") || "none"}`,
    ...(outcome.problems.length > 0
      ? ["Differences:", ...outcome.problems.map((problem) => `- ${problem}`)]
      : []),
    "Production touched: no",
    "Secrets printed: no",
    "",
  ].join("\n");
}

export function parseRestoreCount(text) {
  const [rowCount, minMarker, maxMarker] = text.trim().split("|");

  return {
    rowCount: Number(rowCount),
    minMarker,
    maxMarker,
  };
}

export function buildBackupRestoreSummary({
  sourceContainer,
  targetContainer,
  rowCount,
  minMarker,
  maxMarker,
  dumpFile,
}) {
  return {
    status:
      rowCount === 3 &&
      minMarker === "phase11-alpha" &&
      maxMarker === "phase11-gamma"
        ? "passed"
        : "failed",
    scope: "synthetic-transport-smoke",
    postgresImage: POSTGRES_IMAGE,
    source: sourceContainer,
    isolatedRestoreTarget: targetContainer,
    database: DATABASE_NAME,
    dumpFile,
    restoredRows: rowCount,
    minMarker,
    maxMarker,
    productionTouched: false,
  };
}

export function formatBackupRestoreSummary(summary) {
  return [
    "# Synthetic backup/restore transport smoke",
    "",
    `Status: ${summary.status.toUpperCase()}`,
    `Postgres image: ${summary.postgresImage}`,
    "Scope: three synthetic probe rows; this does not qualify product migrations or disaster recovery.",
    `Source container: ${summary.source}`,
    `Isolated restore target: ${summary.isolatedRestoreTarget}`,
    `Database: ${summary.database}`,
    `Restored rows: ${summary.restoredRows}`,
    `Marker range: ${summary.minMarker} -> ${summary.maxMarker}`,
    "Production touched: no",
    "Secrets printed: no",
    "",
  ].join("\n");
}

export function runBackupRestoreProof() {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "asym-phase11-restore-"));
  const dumpFile = path.join(tempDir, "phase11-restore.dump");
  const sourceContainer = safeName("asym-phase11-source");
  const targetContainer = safeName("asym-phase11-target");

  try {
    for (const container of [sourceContainer, targetContainer]) {
      runInherited("docker", [
        "run",
        "-d",
        "--rm",
        "--name",
        container,
        "-e",
        "POSTGRES_PASSWORD=postgres",
        "-e",
        `POSTGRES_DB=${DATABASE_NAME}`,
        POSTGRES_IMAGE,
      ]);
      waitForPostgres(container);
    }

    dockerExec(sourceContainer, [
      "psql",
      "-U",
      "postgres",
      "-d",
      DATABASE_NAME,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `
        create table public.phase11_restore_probe (
          id integer primary key,
          marker text not null,
          created_at timestamptz not null default now()
        );
        insert into public.phase11_restore_probe (id, marker)
        values
          (1, 'phase11-alpha'),
          (2, 'phase11-beta'),
          (3, 'phase11-gamma');
      `,
    ]);

    dockerExec(sourceContainer, [
      "pg_dump",
      "-U",
      "postgres",
      "-d",
      DATABASE_NAME,
      "--format=custom",
      `--file=${CONTAINER_DUMP_PATH}`,
    ]);
    runInherited("docker", [
      "cp",
      `${sourceContainer}:${CONTAINER_DUMP_PATH}`,
      dumpFile,
    ]);
    runInherited("docker", [
      "cp",
      dumpFile,
      `${targetContainer}:${CONTAINER_DUMP_PATH}`,
    ]);
    dockerExec(targetContainer, [
      "pg_restore",
      "-U",
      "postgres",
      "-d",
      DATABASE_NAME,
      "--clean",
      "--if-exists",
      CONTAINER_DUMP_PATH,
    ]);

    const countOutput = dockerExec(targetContainer, [
      "psql",
      "-U",
      "postgres",
      "-d",
      DATABASE_NAME,
      "-tA",
      "-F",
      "|",
      "-c",
      "select count(*), min(marker), max(marker) from public.phase11_restore_probe;",
    ]);

    const counts = parseRestoreCount(countOutput);

    return buildBackupRestoreSummary({
      sourceContainer,
      targetContainer,
      dumpFile,
      ...counts,
    });
  } finally {
    for (const container of [sourceContainer, targetContainer]) {
      try {
        runInherited("docker", ["rm", "-f", container]);
      } catch {
        // Container may already be gone because --rm was used.
      }
    }

    rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function runCli(
  argv,
  {
    env = process.env,
    log = console.log,
    rehearse = rehearseRestore,
    signal,
  } = {},
) {
  if (argv.length === 0) {
    const summary = runBackupRestoreProof();
    log(formatBackupRestoreSummary(summary));

    return summary.status === "passed" ? 0 : 1;
  }

  const [option, variable, ...rest] = argv;
  const databaseUrl = env[variable];

  if (option !== "--database-url-env" || !databaseUrl || rest.length > 0) {
    throw new Error(
      "Usage: backup-restore-proof.mjs [--database-url-env <NAME>], where <NAME> is a set variable that holds the address of a migrated database on this machine.",
    );
  }

  const outcome = await rehearse(databaseUrl, { signal });
  log(formatRestoreRehearsal(outcome));

  return outcome.status === "passed" ? 0 : 1;
}

if (invokedDirectly(import.meta.url)) {
  const interruption = new AbortController();

  for (const name of ["SIGINT", "SIGTERM"]) {
    process.on(name, () => {
      interruption.abort(
        Object.assign(new Error(`Interrupted by ${name}.`), {
          exitCode: 128 + os.constants.signals[name],
        }),
      );
    });
  }

  let exitCode = 1;

  try {
    exitCode = await runCli(process.argv.slice(2), {
      signal: interruption.signal,
    });
  } catch (error) {
    console.error(`backup-restore-proof: ${error.message}`);
  }

  await setImmediate();
  process.exitCode = interruption.signal.reason?.exitCode ?? exitCode;
}
