import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import ts from "typescript";
import { afterEach, assert, describe, expect, it } from "vitest";

const roots: string[] = [];

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/*
 * Reviews M4 and N4, and the last check's P2 (phase 15): which files under
 * scripts/ may start psql. The rule is blunt, so that no reading of the code
 * can be fooled. In every file under scripts/ but Markdown, the letters
 * "psql", in any case, are counted wherever they stand: in code, in a string,
 * in a comment, in a name (PSQL_BIN, runPsqlQuery, "$PSQL_BIN",
 * /usr/bin/psql, an import of scripts/lib/psql.mjs). Nothing is stripped, so
 * no comment or string can hide them. A file that holds them is a listed
 * starter (PSQL_STARTERS), or is listed by name in PSQL_NAMERS with the
 * reason it needs the word and every line that holds it, trimmed and sorted
 * (phase 16, Q2: a count could not see one mention swapped for another). Any
 * other file that holds them fails, and so does a listed file whose lines
 * change: a new or changed line shows in this file's diff for a reviewer.
 *
 * What this cannot see:
 * - a program name built at run time from parts ("ps" + "ql", a character
 *   code, a decoded string) in a file that otherwise never names psql;
 * - in a listed file, a new line without the word that starts psql through a
 *   value a pinned line already holds under a name without it;
 * - a helper outside scripts/ (packages/, tests/) that starts psql for a
 *   script, or a file git does not track, which the walk skips;
 * - what a listed starter does: the tests of the three shared builders and
 *   the starters' own tests judge that.
 *
 * Amended under D-18 (AL-2681, ruling W8-R6 / D-15 O-4): retired
 * scripts/verify/stripe-data-pipeline.mjs, its unit test, and
 * docs/guides/operations/stripe-data-pipeline.md. Remaining psql starter and
 * outlier-doc pins stay unchanged.
 */
const PSQL_STARTERS = [
  // The three builders of a psql connection from an address: the shared
  // check (databaseUrlProblem) and the shared list (keptAmbientLibpqEnv).
  "scripts/lib/psql.mjs",
  "scripts/release/lib/postgres.mjs",
  "scripts/cms/lib/postgres.mjs",
  // psql, pg_dump and pg_restore inside a Docker container it starts.
  "scripts/verify/backup-restore-proof.mjs",
];

const SHARED_BUILDERS = PSQL_STARTERS.slice(0, 3);

/**
 * The files that name psql and start none, each with why, and every line
 * that holds the letters (in any case, comments included), trimmed and
 * sorted as psqlLines gives them, duplicates kept.
 */
const PSQL_NAMERS = {
  "scripts/github/install-postgresql-client.sh": {
    reason:
      "asks the shared version checker to test the runner's default client before attempting an install, with no database address",
    lines: [
      'import { requirePsqlHonoursRequireAuth } from "./scripts/lib/psql.mjs";',
      'requirePsqlHonoursRequireAuth({ psqlBin: "psql" });',
    ],
  },
  "scripts/platform/operators.mjs": {
    reason:
      "imports the shared connection checker and calls the shared runner with transaction inputs and arguments that never ask for a password (review 4650094359 on #2741: a comment line changed, no psql is started)",
    lines: [
      "* The psql arguments after the connection: never ask for a password (psql",
      "/** The environment psql reads the inputs from. */",
      "/** The environment variables psql reads the inputs from (\\getenv). */",
      "/** The whole psql input for one action: one transaction. */",
      "/** psql statements that put the matching login's id in `asym.operator_user`, or refuse. */",
      "// output, the result; psql's error on standard error and a non-zero exit when",
      "// psql as environment variables read with \\getenv, so they appear neither in",
      "// runner (scripts/lib/psql.mjs), which drops every ambient PG* setting and",
      "// this machine (`isLoopbackDatabaseUrl`). psql starts only through the shared",
      "MIN_PSQL_MAJOR,",
      "[PSQL_INPUTS.actor]: parsed.actor,",
      '[PSQL_INPUTS.email]: parsed.email ?? "",',
      "[PSQL_INPUTS.reason]: parsed.reason,",
      '[PSQL_INPUTS.userId]: parsed.userId ?? "",',
      `\\\\getenv op_email \${PSQL_INPUTS.email}`,
      `\\\\getenv op_reason \${PSQL_INPUTS.reason}`,
      `\`error: could not start the database client. Install postgresql-client \${MIN_PSQL_MAJOR} or later and check PSQL_BIN.\`,`,
      "args: [...PSQL_ARGS],",
      "baseEnv: { ...env, ...psqlInputs(parsed) },",
      `const FIND_USER = \`\\\\getenv op_user_id \${PSQL_INPUTS.userId}`,
      `const READ_ACTOR = \`\\\\getenv op_actor \${PSQL_INPUTS.actor}`,
      "const result = spawnPsql({",
      "export const PSQL_ARGS = Object.freeze([",
      "export const PSQL_INPUTS = Object.freeze({",
      "export function psqlInputs(parsed) {",
      'psqlBin: env.PSQL_BIN?.trim() || "psql",',
      "spawnPsql,",
      '} from "../lib/psql.mjs";',
    ],
  },
  "scripts/db/backfill-donor-giving.mjs": {
    reason:
      "AL-2681: the donor giving backfill imports the loopback check and the shared runner, which is its runner's default query and runs each committed batch and the coverage check with --no-password, the client deadline and the environment it is given, names the binary in its one error message, refuses at admission an address the shared check would refuse for psql (naming psql in that usage message), and passes PSQL_BIN on; it starts no database client of its own",
    lines: [
      '"BACKFILL_DATABASE_URL is refused: psql would not take it as written (a key in its query, such as options, or its shape); give the plain address and set nothing else in it.",',
      `\`error: \${where}: the database could not be reached, or its client could not start (postgresql-client 16 or later, PSQL_BIN).\`,`,
      "if (databaseUrlProblem(databaseUrl, { forPsql: true }) !== null) {",
      'import { isLoopbackDatabaseUrl, runPsqlQuery } from "../lib/psql.mjs";',
      'psqlBin: env.PSQL_BIN?.trim() || "psql",',
      "query = runPsqlQuery,",
    ],
  },
  "scripts/db/generate-types.mjs": {
    reason:
      "strips ambient PSQL_BIN from the sanitized child environment before running migrations via scripts/verify/supabase-migrations.mjs; starts no database client of its own",
    lines: [
      "!/^(DOCKER_|PG|SUPABASE_(?!CLI_FORCE_PINNED$)|DATABASE_URL$|PSQL_BIN$)/i.test(",
    ],
  },
  "scripts/e2e/run-operator-mfa.mjs": {
    reason:
      "imports the loopback checks for the local stack; starts no database client",
    lines: [
      'import { LOOPBACK_HOSTS, isLoopbackDatabaseUrl } from "../lib/psql.mjs";',
    ],
  },
  "scripts/e2e/run-n2-on-proof.mts": {
    reason:
      "N2 part 2c (AL-2671): imports the loopback check and the shared runner, through which it reads the proof's person and puts that person's password hash back on a local database marked disposable, and names the psql binary the disposable-database check runs; starts no database client of its own",
    lines: [
      'import { isLoopbackDatabaseUrl, runPsqlQuery } from "../lib/psql.mjs";',
      'psqlBin: "psql",',
      "return runPsqlQuery({",
    ],
  },
  "scripts/e2e/run-giving-stripe-test-proof.mts": {
    reason:
      "AL-2681 PR 2b: the opt-in Level 2 runner names the psql binary the disposable-database check runs before the proof writes its fixture (PSQL_BIN when set, psql otherwise; its injectable check names the field in its type); it starts no database client of its own",
    lines: ['psqlBin: env.PSQL_BIN?.trim() || "psql",', "psqlBin: string;"],
  },
  "scripts/e2e/server-env.mjs": {
    reason:
      "FR-106 (AL-2671): the allowlist of a Playwright run names PSQL_BIN, the binary the shared runner reads when a spec queries through it; starts no database client",
    lines: ['"PSQL_BIN",'],
  },
  "scripts/cms/lib/migration-target.mjs": {
    reason:
      "comments and two messages that name the CMS runner's psql and the CA file it reads",
    lines: [
      '"A hosted CMS migration address names its own CA (sslrootcert). Leave it out: Payload reads the CA from PAYLOAD_DATABASE_SSL_CA and the runner\'s psql from PGSSLROOTCERT.",',
      "\"A hosted CMS migration needs the project's CA: set PAYLOAD_DATABASE_SSL_CA to its PEM, for Payload, and PGSSLROOTCERT to a file holding the same certificate, for the runner's psql. The release job sets both from RELEASE_DATABASE_SSL_CA.\",",
      "// PGSSLROOTCERT for the runner's psql (lib/postgres.mjs), while Payload",
      "// and the runner's psql against the file PGSSLROOTCERT names.",
      "// the runner's psql (lib/postgres.mjs drops it) or Payload.",
    ],
  },
  "scripts/api-contract/stack.mjs": {
    reason:
      "imports isLoopbackDatabaseUrl and spawnPsql from scripts/lib/psql.mjs and runs psql only through spawnPsql after verifying the disposable database marker",
    lines: [
      `\`could not \${action} the API contract database: psql exited \${result.status ?? result.signal}\`,`,
      'const psqlBin = process.env.PSQL_BIN?.trim() || "psql";',
      "const result = spawnPsql({",
      "function runDisposablePsql(url, { action, args, input }) {",
      'import { isLoopbackDatabaseUrl, spawnPsql } from "../lib/psql.mjs";',
      "psqlBin,",
      "requireDisposableDatabase({ databaseUrl, action, psqlBin });",
      "runDisposablePsql(url, {",
      "runDisposablePsql(url, {",
    ],
  },
  "scripts/cms/lib/supabase.mjs": {
    reason: "imports and calls runPsqlFile from the CMS builder",
    lines: [
      "runPsqlFile(filePath);",
      "runPsqlFile(seedSqlPath);",
      "runPsqlFile,",
    ],
  },
  "scripts/cms/qualify-payload-pin.mjs": {
    reason: "imports isLoopbackDatabaseUrl from scripts/lib/psql.mjs",
    lines: ['import { isLoopbackDatabaseUrl } from "../lib/psql.mjs";'],
  },
  "scripts/cms/verify-local.mjs": {
    reason: "imports and calls runPsql from the CMS builder",
    lines: [
      'import { queryJson, runPsql } from "./lib/postgres.mjs";',
      'runPsql("select 1;");',
    ],
  },
  "scripts/lib/environment-marker.mjs": {
    reason:
      "reads the marker through runPsqlQuery, handing on psqlBin from PSQL_BIN",
    lines: [
      "function query(databaseUrl, sql, psqlBin) {",
      'import { isLoopbackDatabaseUrl, runPsqlQuery } from "./psql.mjs";',
      'psqlBin = process.env.PSQL_BIN?.trim() || "psql",',
      'psqlBin = process.env.PSQL_BIN?.trim() || "psql",',
      "psqlBin,",
      "psqlBin,",
      "readKind: () => readEnvironmentMarker({ databaseUrl, psqlBin }),",
      "return runPsqlQuery({ databaseUrl, sql, psqlBin }).trim();",
    ],
  },
  "scripts/lib/local-database.mjs": {
    reason:
      "the `local-database.mjs psql` entry: shell scripts run psql through spawnPsql here, and its usage and messages name it",
    lines: [
      '"usage: node scripts/lib/local-database.mjs admit|psql <ENV_VARIABLE> [psql arguments]\\n",',
      "//     psql's status.",
      "//     refuses (1) a URL the decision does not admit; otherwise runs psql on it",
      "//     through spawnPsql (the URL is the whole target, every ambient PG*",
      "//   node scripts/lib/local-database.mjs psql SUPABASE_DB_URL [psql arguments]",
      "// The repository's one local-database decision and psql runner for shell",
      `\`Refusing to run psql: \${variable} does not name a database on this machine.\\n\`,`,
      "args: psqlArgs,",
      'const COMMANDS = new Set(["admit", "psql"]);',
      "const [command, variable, ...psqlArgs] = argv;",
      "const result = spawnPsql({",
      'import { isLoopbackDatabaseUrl, spawnPsql } from "./psql.mjs";',
      `process.stderr.write(\`could not run psql: \${result.error.message}\\n\`);`,
    ],
  },
  "scripts/release/lib/bootstrap-data.mjs": {
    reason:
      "Uses the shared transaction runner to remove the migration fixture after checking the candidate data.",
    lines: [
      "export function removeFixtureOrganization({ databaseUrl, run = runPsql }) {",
      'import { queryJson, runPsql } from "./postgres.mjs";',
    ],
  },
  "scripts/release/lib/database-target.mjs": {
    reason:
      "a comment, and the shared check's forPsql option for an address the reset guard hands psql",
    lines: [
      "// Review K1: the URL also reaches psql (the reset wrapper reads the marker",
      "// through scripts/lib/psql.mjs), so it must be one libpq reads as `URL` does,",
      "// with only the query keys psql may take.",
      "const libpqProblem = databaseUrlProblem(databaseUrl, { forPsql: true });",
    ],
  },
  "scripts/release/lib/scram.mjs": {
    reason: "a comment comparing the verifier with psql's \\password",
    lines: [
      "// reaches the server, its statement log or argv (what psql's \\password does).",
    ],
  },
  "scripts/release/production-bootstrap.mjs": {
    reason:
      "Requires the hosted release client version before contacting a named candidate.",
    lines: ["requirePsqlForHostedRelease();", "requirePsqlForHostedRelease,"],
  },
  "scripts/release/release-database.mjs": {
    reason:
      "calls runPsql and requirePsqlHonoursRequireAuth, passes psqlBin, names the default-privilege inspection command in recovery advice, and comments",
    lines: [
      '"Inspect the grants with psql\'s \\\\ddp.",',
      "* (lib/postgres.mjs), the reset guard (scripts/lib/psql.mjs) and the Supabase",
      "* (scripts/lib/psql.mjs keeps an ambient PGPASSWORD). SUPABASE_CLI_FORCE_PINNED",
      "* Reviews M3 and N6: a hosted step stops, before it connects, unless the psql",
      "* from PAYLOAD_DATABASE_SSL_CA, and the runner's own psql check from the file",
      "* it starts psql on a hosted address. The release workflow installs Ubuntu's",
      "* published passwords in the psql variable :'published' (a JSON array). Only",
      "* the address names it as `sslrootcert`, which the job's own psql",
      "* the shared one in scripts/lib/psql.mjs, which each builder also runs before",
      "// command line. The job's own psql queries (lib/postgres.mjs) take the",
      "export function requirePsqlForHostedRelease({ psqlBin, run } = {}) {",
      "if (psqlBin) {",
      'import { queryJson, runPsql } from "./lib/postgres.mjs";',
      'import { requirePsqlHonoursRequireAuth } from "../lib/psql.mjs";',
      "overrides.psqlBin = psqlBin;",
      "requirePsqlForHostedRelease();",
      "requirePsqlHonoursRequireAuth({",
      "run = runPsql,",
      "run = runPsql,",
      "run = runPsql,",
      "run = runPsql,",
      "run = runPsql,",
      "run = runPsql,",
      "run = runPsql,",
    ],
  },
  "scripts/seed-demo.sh": {
    reason:
      "`require_cmd psql`, and local_psql, which runs the `local-database.mjs psql` entry",
    lines: [
      "# (spawnPsql, scripts/lib/psql.mjs): the URL is the whole target, every",
      "# Runs psql on SUPABASE_DB_URL through the repository's one psql runner",
      'local_psql -v ON_ERROR_STOP=1 -P pager=off -c "',
      'local_psql -v ON_ERROR_STOP=1 -P pager=off -c "',
      "local_psql() {",
      'node "$SCRIPT_DIR/lib/local-database.mjs" psql SUPABASE_DB_URL "$@"',
      "require_cmd psql",
    ],
  },
  "scripts/supabase-cli.mjs": {
    reason: "a comment on how the reset guard reads the marker",
    lines: [
      "// AL-2674): the `--db-url` value and the local stack through psql, a linked",
    ],
  },
  "scripts/verify/production-bootstrap.mjs": {
    reason:
      "Imports the shared local database address check for the rollback rehearsal.",
    lines: ['import { isLoopbackDatabaseUrl } from "../lib/psql.mjs";'],
  },
  "scripts/release/shared-development.mjs": {
    reason:
      "Uses the shared release runner and client version check for the separately gated development database.",
    lines: [
      'import { queryJson, runPsql } from "./lib/postgres.mjs";',
      "requirePsql = requirePsqlForHostedRelease,",
      "requirePsql();",
      "requirePsqlForHostedRelease,",
      "run = runPsql,",
    ],
  },
  "scripts/verify/field-policy-census.mjs": {
    reason: "runs its catalog query through runPsqlQuery, handing on PSQL_BIN",
    lines: [
      "function readCatalog(manifest, { databaseUrl, psqlBin }) {",
      'import { isLoopbackDatabaseUrl, runPsqlQuery } from "../lib/psql.mjs";',
      'psqlBin = process.env.PSQL_BIN || "psql",',
      "readCatalog(manifest, { databaseUrl, psqlBin }),",
      "runPsqlQuery({ databaseUrl, sql: catalogSql(manifest), psqlBin }).trim(),",
    ],
  },
  "scripts/verify/seed-counts.mjs": {
    reason:
      "counts rows through runPsqlQuery, handing on PSQL_BIN, and a message",
    lines: [
      "* Counts rows through the shared psql runner (scripts/lib/psql.mjs), which",
      `\`psql could not count \${table}: \${error instanceof Error ? error.message : error}\`,`,
      "count: count ?? ((table) => psqlCount({ databaseUrl, table })),",
      "export function psqlCount({",
      'import { runPsqlQuery } from "../lib/psql.mjs";',
      'psqlBin = process.env.PSQL_BIN?.trim() || "psql",',
      'return runPsqlQuery({ databaseUrl, sql, psqlBin }).replaceAll(/\\s/g, "");',
    ],
  },
  "scripts/verify/supabase-migrations.mjs": {
    reason:
      "checks the target and optionally reads the installed routine catalog through runPsqlQuery, refuses embedded meta-commands, then uses spawnPsql for isolated files, the shared replay, optional non-superuser provisioning and cleanup, and the post-migration probes. Passes PSQL_BIN to these and the tenant RLS catalog gate.",
    lines: [
      "// Every psql below runs through psqlConnection: the URL is the whole target,",
      `console.error(\`error: Failed to run psql: \${result.error.message}\`);`,
      `console.error(\`error: Refusing a psql meta-command in \${file}.\`);`,
      'const psqlBin = process.env.PSQL_BIN?.trim() || "psql";',
      "const result = runPsqlQuery({",
      "const result = spawnPsql({",
      "function runPsql(label, args, input, targetUrl = databaseUrl) {",
      "psqlBin,",
      "psqlBin,",
      "psqlBin,",
      "psqlBin,",
      "psqlBin,",
      "runPsql(",
      "runPsql(",
      "runPsql(",
      "runPsql(",
      'runPsql("bootstrap Supabase compatibility schemas", [',
      `runPsql(\`apply \${fileName}\`, args);`,
      `runPsql(\`apply hosted Supabase default privileges (\${HOSTED_DEFAULTS})\`, [`,
      "runPsqlQuery({",
      "runPsqlQuery,",
      "spawnPsql({",
      "spawnPsql,",
      '} from "../lib/psql.mjs";',
    ],
  },
  "scripts/verify/tenant-rls-catalog.mjs": {
    reason: "runs its catalog query through runPsqlQuery, handing on psqlBin",
    lines: [
      "* Runs the catalog query through psql (the census pattern) and evaluates it",
      "* against the exception list and the anon allowlist. Throws when psql fails",
      "const stdout = runPsqlQuery({",
      'import { runPsqlQuery } from "../lib/psql.mjs";',
      'psqlBin = "psql",',
      "psqlBin,",
    ],
  },
} satisfies Record<string, { reason: string; lines: string[] }>;

const namersByFile = new Map(Object.entries(PSQL_NAMERS));

/**
 * Every file git tracks under `dir` that holds the letters psql in any case,
 * whatever its extension but Markdown, as `dir/...` (phase 16, Q3; PR 3028
 * review, note 15): one git grep finds them, and only they are read. An
 * untracked or ignored file, a local log say, is not listed, so it cannot
 * fail this test on one machine only.
 */
function scriptsFilesNamingPsql(dir = "scripts", env = process.env): string[] {
  const result = spawnSync(
    "git",
    ["grep", "-l", "-i", "-z", "psql", "--", ".", ":(exclude)*.md"],
    { cwd: dir, env, encoding: "utf-8" },
  );

  if (result.status === 1) {
    return [];
  }

  if (result.status !== 0) {
    throw new Error(`git grep failed: ${result.stderr || result.error}`);
  }

  return result.stdout
    .split("\0")
    .filter(Boolean)
    .map((file) => `${dir}/${file}`);
}

/** How many times `source` holds the letters psql, in any case. */
const psqlCount = (source: string) => source.match(/psql/gi)?.length ?? 0;

const psqlLines = (source: string) =>
  source
    .split("\n")
    .filter((line) => /psql/i.test(line))
    .map((line) => line.trim())
    .sort();

/** Why a file under scripts/ breaks the rule above, or null. */
function psqlProblem(file: string, source: string): string | null {
  if (file.endsWith(".md")) {
    return null;
  }

  const count = psqlCount(source);

  if (count === 0 || PSQL_STARTERS.includes(file)) {
    return null;
  }

  const listed = namersByFile.get(file);

  if (!listed) {
    return `${file} names psql ${count} time(s) and is neither a listed starter nor listed in PSQL_NAMERS. A script runs psql through scripts/lib/psql.mjs, or a shell script through scripts/lib/local-database.mjs; list a file that only names it, with the reason and its lines.`;
  }

  const lines = psqlLines(source);

  if (JSON.stringify(lines) === JSON.stringify([...listed.lines].sort())) {
    return null;
  }

  const unpinned = lines.filter((line) => !listed.lines.includes(line));
  const gone = listed.lines.filter((line) => !lines.includes(line));

  return `${file}'s lines that name psql differ from PSQL_NAMERS (not pinned: ${JSON.stringify(unpinned)}; pinned but gone: ${JSON.stringify(gone)}; ${lines.length} line(s) against ${listed.lines.length} pinned). Check that the change starts no psql, then pin the lines and update the reason.`;
}

/** The forms the last check (phase 15, P2) found passing the patterns. */
const REVIEWER_FORMS: [string, string, string][] = [
  [
    "execSync with a command string and no import",
    "scripts/x/exec-sync.mjs",
    'import { execSync } from "node:child_process";\nexecSync("psql -c \'select 1\'");\n',
  ],
  [
    "exec with a command string and no import",
    "scripts/x/exec.mjs",
    'import { exec } from "node:child_process";\nexec("psql -c \'select 1\'");\n',
  ],
  [
    "a full path",
    "scripts/x/full-path.mjs",
    'import { spawnSync } from "node:child_process";\nspawnSync("/usr/bin/psql", ["-c", "select 1"]);\n',
  ],
  [
    "a shell",
    "scripts/x/shell.mjs",
    'import { spawnSync } from "node:child_process";\nspawnSync("sh", ["-c", "psql -c \'select 1\'"]);\n',
  ],
  [
    "a computed program name beside an import of psql.mjs",
    "scripts/x/computed.mjs",
    'import { runPsqlQuery } from "../lib/psql.mjs";\nimport { spawnSync } from "node:child_process";\nconst bin = ["ps", "ql"].join("");\nspawnSync(bin, ["-c", "select 1"]);\n',
  ],
  [
    "Bun.spawn beside an import of psql.mjs",
    "scripts/x/bun-spawn.mjs",
    'import { isLoopbackDatabaseUrl } from "../lib/psql.mjs";\nBun.spawn(["psql", "-c", "select 1"]);\n',
  ],
  [
    'a local helper called as run("psql") beside an import of psql.mjs',
    "scripts/x/helper.mjs",
    'import { isLoopbackDatabaseUrl } from "../lib/psql.mjs";\nimport { spawnSync } from "node:child_process";\nconst run = (bin) => spawnSync(bin, ["-c", "select 1"]);\nrun("psql");\n',
  ],
  [
    "a .mts file",
    "scripts/x/start.mts",
    'import { spawnSync } from "node:child_process";\nspawnSync("psql", ["-c", "select 1"]);\n',
  ],
  [
    "a .cts file",
    "scripts/x/start.cts",
    'const { spawnSync } = require("node:child_process");\nspawnSync("psql", ["-c", "select 1"]);\n',
  ],
  [
    "a .bash file",
    "scripts/x/start.bash",
    '#!/usr/bin/env bash\npsql -c "select 1"\n',
  ],
  [
    "a .py file",
    "scripts/x/start.py",
    'import subprocess\nsubprocess.run(["psql", "-c", "select 1"])\n',
  ],
  [
    "a file with no extension",
    "scripts/x/start",
    '#!/bin/sh\npsql -c "select 1"\n',
  ],
  ["if before psql", "scripts/x/if.sh", 'if psql -c "select 1"; then :; fi\n'],
  [
    "while before psql",
    "scripts/x/while.sh",
    'while psql -c "select 1"; do break; done\n',
  ],
  [
    "until before psql",
    "scripts/x/until.sh",
    'until psql -c "select 1"; do sleep 1; done\n',
  ],
  [
    "elif before psql",
    "scripts/x/elif.sh",
    'if false; then :\nelif psql -c "select 1"; then :; fi\n',
  ],
  ["! before psql", "scripts/x/not.sh", '! psql -c "select 1"\n'],
  ["sudo -u x psql", "scripts/x/sudo.sh", 'sudo -u x psql -c "select 1"\n'],
  ["timeout 5 psql", "scripts/x/timeout.sh", 'timeout 5 psql -c "select 1"\n'],
  ["nohup psql", "scripts/x/nohup.sh", 'nohup psql -c "select 1"\n'],
  [
    "xargs -r psql",
    "scripts/x/xargs.sh",
    'echo "select 1" | xargs -r psql -c\n',
  ],
  ["env -i psql", "scripts/x/env-i.sh", 'env -i psql -c "select 1"\n'],
  ['"$PSQL_BIN"', "scripts/x/bin.sh", '"$PSQL_BIN" -c "select 1"\n'],
  [
    "code after a string that holds //",
    "scripts/x/slashes.mjs",
    'import { execSync } from "node:child_process";\nconst note = "see a // b"; execSync("psql -c \'select 1\'");\n',
  ],
  [
    "code between strings that hold /* and */",
    "scripts/x/stars.mjs",
    'import { execSync } from "node:child_process";\nconst open = "/*"; execSync("psql -c \'select 1\'"); const close = "*/";\n',
  ],
];

describe("the files under scripts/ that start psql (review M4)", () => {
  it("every file that names psql is a listed starter, or is listed by name with its lines", () => {
    const lines = new Map<string, string[]>();

    for (const file of scriptsFilesNamingPsql()) {
      const source = readFileSync(file, "utf-8");
      expect(psqlProblem(file, source)).toBeNull();
      lines.set(file, psqlLines(source));
    }

    // No entry outlives its file, or the need for the word.
    for (const [file, entry] of Object.entries(PSQL_NAMERS)) {
      expect(lines.get(file), file).toEqual(entry.lines);
      expect(entry.lines, file).toEqual([...entry.lines].sort());
      expect(entry.reason.length, file).toBeGreaterThan(20);
    }

    for (const file of PSQL_STARTERS) {
      expect(lines.get(file)?.length, file).toBeGreaterThan(0);
    }
  });

  // Review N4: the rule holds on code, not on what a comment says.
  it.each([
    [
      "a comment that names the runner, and a direct start",
      "scripts/x/comment.mjs",
      '// goes through scripts/lib/psql.mjs\nimport { spawnSync } from "node:child_process";\nspawnSync("psql", ["-c", "select 1"]);\n',
    ],
    [
      "a real import, and a direct start beside it",
      "scripts/x/both.mjs",
      'import { runPsqlQuery } from "../lib/psql.mjs";\nimport { spawnSync } from "node:child_process";\nspawnSync(process.env.PSQL_BIN || "psql", ["-c", "select 1"]);\n',
    ],
    [
      "a shell psql after &&",
      "scripts/x/and.sh",
      '#!/usr/bin/env bash\ncd /tmp && psql -c "select 1"\n',
    ],
    [
      "a shell psql in a command substitution",
      "scripts/x/sub.sh",
      '#!/usr/bin/env bash\ncount=$(psql -tAc "select 1")\n',
    ],
    [
      "a shell psql after an assignment",
      "scripts/x/env.sh",
      '#!/usr/bin/env bash\nPGHOST=elsewhere psql -c "select 1"\n',
    ],
  ])("refuses %s", (_case, file, source) => {
    expect(psqlProblem(file, source)).not.toBeNull();
  });

  // The last check's P2 (phase 15): every form the reviewer found that
  // passed the earlier patterns, planted as a file that is not listed.
  it.each(REVIEWER_FORMS)("refuses %s", (_case, file, source) => {
    expect(psqlProblem(file, source)).not.toBeNull();
  });

  // Phase 16, Q3: the walk lists what git tracks, whatever its extension, so
  // a local log or an ignored file under scripts/ fails no one's run.
  it("lists the files git tracks under scripts/ that name psql, whatever their extension, and no other file, so the walk reads only what one git grep lists (PR 3028 review, note 15)", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "q3-walk-"));
    roots.push(root);
    const foreignIndex = path.join(root, "caller-index");
    const inherited = { ...process.env, GIT_INDEX_FILE: foreignIndex };

    const localKeys = new Set(
      execFileSync("git", ["rev-parse", "--local-env-vars"], {
        encoding: "utf-8",
      })
        .trim()
        .split(/\r?\n/),
    );

    const env = Object.fromEntries(
      Object.entries(inherited).filter(([key]) => !localKeys.has(key)),
    );

    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, stdio: "pipe", env });

    git("init", "-q");
    const scripts = path.join(root, "scripts");
    mkdirSync(path.join(scripts, "cache"), { recursive: true });
    mkdirSync(path.join(scripts, "node_modules"));
    const tracked = ["a.mts", "b.cts", "c.bash", "d.py", "run"];

    for (const name of tracked) {
      writeFileSync(path.join(scripts, name), "psql\n");
    }

    writeFileSync(path.join(scripts, "d.py"), "PSQL_BIN = 'x'\n");
    writeFileSync(path.join(scripts, "plain.mjs"), "export const a = 42;\n");
    writeFileSync(path.join(scripts, "e.md"), "psql\n");
    writeFileSync(path.join(root, ".gitignore"), "scripts/cache/\n");
    writeFileSync(path.join(scripts, "cache", "ignored.log"), "psql\n");
    writeFileSync(path.join(scripts, "untracked.log"), "psql\n");
    writeFileSync(path.join(scripts, "node_modules", "dep.js"), "psql\n");
    git(
      "add",
      "--",
      ...[...tracked, "plain.mjs", "e.md"].map((name) => `scripts/${name}`),
    );
    expect(existsSync(foreignIndex)).toBe(false);
    expect(
      scriptsFilesNamingPsql(scripts, env)
        .map((file) => path.basename(file))
        .sort(),
    ).toEqual([...tracked].sort());
  });

  // A new file that names psql is listed by name, even when it only hands
  // psql to the runner: the list is what a reviewer reads.
  it.each([
    [
      "an unlisted import that hands psql to the runner",
      "scripts/x/ok.mjs",
      'import { runPsqlQuery } from "../lib/psql.mjs";\nconst psqlBin = process.env.PSQL_BIN?.trim() || "psql";\nrunPsqlQuery({ databaseUrl, sql: "select 1", psqlBin });\n',
    ],
    [
      "an unlisted shell script that goes through the local-database helper",
      "scripts/x/ok.sh",
      '#!/usr/bin/env bash\nrequire_cmd psql\nlocal_psql() {\n  node "$SCRIPT_DIR/lib/local-database.mjs" psql SUPABASE_DB_URL "$@"\n}\nlocal_psql -c "select 1"\n',
    ],
    [
      "an unlisted file that names psql in a comment only",
      "scripts/x/comment-only.mjs",
      "// psql is never started here.\nexport const answer = 42;\n",
    ],
  ])("refuses %s, until it is listed", (_case, file, source) => {
    expect(psqlProblem(file, source)).toMatch(/not.*listed|neither/);
  });

  // Phase 16, Q2: a count cannot see a swap. Reword the one comment that
  // names psql in a listed file, add a direct start, and the count is the
  // same; the pinned lines are not.
  it("refuses a listed file whose comment loses the word while a start gains it", () => {
    const file = "scripts/release/lib/scram.mjs";
    const original = readFileSync(file, "utf-8");
    expect(psqlCount(original)).toBe(1);
    const swapped = `${original.replace(/psql's/i, "the client's")}\nspawnSync("psql", ["-c", "select 1"]);\n`;
    expect(psqlCount(swapped)).toBe(1);
    expect(psqlProblem(file, swapped)).toMatch(
      /not pinned: \["spawnSync\(\\"psql\\".*pinned but gone: \["\/\/ reaches the server/,
    );
  });

  it("refuses a listed file with one more line that names psql", () => {
    const file = "scripts/lib/environment-marker.mjs";
    const source = `${readFileSync(file, "utf-8")}\nspawnSync(psqlBin, ["-c", "select 1"]);\n`;
    expect(psqlProblem(file, source)).toMatch(
      /not pinned: \["spawnSync\(psqlBin.*9 line\(s\) against 8 pinned/,
    );
  });

  it("refuses a listed file with the same line once more", () => {
    const file = "scripts/lib/environment-marker.mjs";
    const source = `${readFileSync(file, "utf-8")}\n    psqlBin,\n`;
    expect(psqlProblem(file, source)).toMatch(/9 line\(s\) against 8 pinned/);
  });

  // The same lines and the same number of them, but one repeated line traded
  // for another: still a change.
  it("refuses a listed file that trades one repeated line for another", () => {
    const file = "scripts/lib/environment-marker.mjs";

    const source = readFileSync(file, "utf-8").replace(
      /^\s*psqlBin,$/m,
      "function query(databaseUrl, sql, psqlBin) {",
    );

    const lines = psqlLines(source);
    const pinned = PSQL_NAMERS[file];
    assert.isDefined(pinned, file);
    expect(new Set(lines)).toEqual(new Set(pinned.lines));
    expect(lines).toHaveLength(pinned.lines.length);
    expect(psqlProblem(file, source)).not.toBeNull();
  });

  it.each([
    [
      "a file that never names psql",
      "scripts/x/plain.mjs",
      'import { spawnSync } from "node:child_process";\nspawnSync("ls", ["-l"]);\n',
    ],
    [
      "Markdown",
      "scripts/x/README.md",
      "Run `psql` through `scripts/lib/psql.mjs`.\n",
    ],
    [
      "a listed starter",
      "scripts/verify/backup-restore-proof.mjs",
      'spawnSync("docker", ["exec", "db", "psql", "-c", "select 1"]);\n',
    ],
  ])("accepts %s", (_case, file, source) => {
    expect(psqlProblem(file, source)).toBeNull();
  });

  it("the three shared builders call the one check and keep the one list", () => {
    for (const file of SHARED_BUILDERS) {
      const source = readFileSync(file, "utf-8");
      expect(source, file).toMatch(/\bdatabaseUrlProblem\(/);
      expect(source, file).toMatch(/\bkeptAmbientLibpqEnv\(/);
    }

    expect(existsSync("scripts/verify/stripe-data-pipeline.mjs")).toBe(false);
    expect(existsSync("tests/unit/scripts/stripe-data-pipeline.test.ts")).toBe(
      false,
    );
    expect(existsSync("docs/guides/operations/stripe-data-pipeline.md")).toBe(
      false,
    );
  });

  it.each(["scripts/AGENTS.md", "scripts/lib/psql.mjs"])(
    "%s names every starter, and the document gate that starts none",
    (file) => {
      const text = readFileSync(file, "utf-8");

      for (const starter of PSQL_STARTERS) {
        expect(text, starter).toContain(starter);
      }

      expect(text).toContain(
        "scripts/document-cutover/assess-document-cutover.ts",
      );
      expect(text).toContain("KEPT_AMBIENT_LIBPQ_ENV");
      expect(text).not.toMatch(/\bthree files start `?psql/i);
    },
  );
});

const CHILD_STARTERS = new Set([
  "spawn",
  "spawnSync",
  "execFile",
  "execFileSync",
]);

const PSQL_SHORT_OPTIONS_WITH_VALUE = new Set("cdfFhLoPpRTUv");

const PSQL_LONG_OPTIONS_WITH_VALUE = new Set([
  "command",
  "dbname",
  "field-separator",
  "file",
  "host",
  "log-file",
  "output",
  "port",
  "pset",
  "record-separator",
  "set",
  "table-attr",
  "username",
  "variable",
]);

const MAX_ARGUMENT_LISTS = 256;
const ATTACHED_VALUE = "\u0000";

type DatabaseArgument = { index: number; element: ts.Expression | null };

function databaseArgumentOf(
  list: ts.Expression[],
  literal: (node: ts.Expression) => string | null,
): DatabaseArgument | null {
  let dbname: DatabaseArgument | null = null;
  let positional: DatabaseArgument | null = null;
  let options = true;

  const args = list.entries();

  for (const [index, element] of args) {
    const value = literal(element);

    if (options && value === "--") {
      options = false;
      continue;
    }

    if (options && value !== null && value.startsWith("--")) {
      const equals = value.indexOf("=");
      const name = value.slice(2, equals === -1 ? undefined : equals);
      const attached = equals !== -1 || value.includes(ATTACHED_VALUE);

      if (name === "dbname") {
        dbname = attached
          ? { index, element: null }
          : { index: index + 1, element: list[index + 1] ?? null };
      }

      if (!attached && PSQL_LONG_OPTIONS_WITH_VALUE.has(name)) {
        args.next();
      }

      continue;
    }

    if (options && value !== null && value.startsWith("-") && value !== "-") {
      for (let at = 1; at < value.length; at++) {
        const letter = value.charAt(at);

        if (!PSQL_SHORT_OPTIONS_WITH_VALUE.has(letter)) {
          continue;
        }

        const attached = at + 1 < value.length;

        if (letter === "d") {
          dbname = attached
            ? { index, element: null }
            : { index: index + 1, element: list[index + 1] ?? null };
        }

        if (!attached) {
          args.next();
        }

        break;
      }

      continue;
    }

    positional ??= { index, element };
  }

  return dbname ?? positional;
}

function psqlAddressArguments(file: string, source: string): string[] {
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
  );

  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    allowJs: true,
    types: [],
    target: ts.ScriptTarget.Latest,
  };

  const host = ts.createCompilerHost(options);
  const isFile = (name: string) => path.resolve(name) === path.resolve(file);

  const checker = ts
    .createProgram({
      rootNames: [file],
      options,
      host: {
        ...host,
        fileExists: isFile,
        readFile: () => undefined,
        getSourceFile: (name) => (isFile(name) ? parsed : undefined),
      },
    })
    .getTypeChecker();

  const declarationsOf = (identifier: ts.Identifier): ts.Declaration[] =>
    checker.getSymbolAtLocation(identifier)?.declarations ?? [];

  const unwrap = (node: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
      ? unwrap(node.expression)
      : node;

  const isPsqlConnectionCall = (node: ts.Expression): boolean => {
    const value = unwrap(node);

    if (!ts.isCallExpression(value)) {
      return false;
    }

    const callee = value.expression;

    return (
      (ts.isIdentifier(callee) && callee.text === "psqlConnection") ||
      (ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "psqlConnection")
    );
  };

  const builtByPsqlConnection = (declaration: ts.Declaration): boolean =>
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer !== undefined &&
    isPsqlConnectionCall(declaration.initializer);

  const isConnectionBinding = (declaration: ts.Declaration): boolean => {
    if (!ts.isBindingElement(declaration)) {
      return false;
    }

    const property = declaration.propertyName ?? declaration.name;
    const pattern = declaration.parent;

    return (
      (ts.isIdentifier(property) || ts.isStringLiteral(property)) &&
      property.text === "connection" &&
      ts.isObjectBindingPattern(pattern) &&
      builtByPsqlConnection(pattern.parent)
    );
  };

  const initializers = new Map<string, ts.Expression[]>();

  const collect = (node: ts.Node) => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      initializers.set(node.name.text, [
        ...(initializers.get(node.name.text) ?? []),
        node.initializer,
      ]);
    }

    ts.forEachChild(node, collect);
  };

  collect(parsed);
  const text = (node: ts.Node) => node.getText(parsed);

  const startsPsql = (program: ts.Expression) =>
    /psql/i.test(text(program)) ||
    (ts.isIdentifier(program) &&
      (initializers.get(program.text) ?? []).some((value) =>
        /psql/i.test(text(value)),
      ));

  const isAlternative = (node: ts.Expression): node is ts.BinaryExpression =>
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken);

  const resolve = <T>(
    identifier: ts.Identifier,
    seen: ReadonlySet<ts.Node>,
    read: (initializer: ts.Expression, next: ReadonlySet<ts.Node>) => T[],
    unknown: T,
  ): T[] => {
    const declarations = declarationsOf(identifier);

    if (declarations.length === 0) {
      return [unknown];
    }

    return declarations.flatMap((declaration) => {
      if (seen.has(declaration)) {
        return [unknown];
      }

      const next = new Set(seen).add(declaration);

      if (
        ts.isVariableDeclaration(declaration) &&
        ts.isIdentifier(declaration.name) &&
        declaration.initializer
      ) {
        return read(declaration.initializer, next);
      }

      if (ts.isParameter(declaration) && declaration.initializer) {
        return [unknown, ...read(declaration.initializer, next)];
      }

      return [unknown];
    });
  };

  const values = (
    node: ts.Expression,
    seen: ReadonlySet<ts.Node>,
  ): ts.Expression[] => {
    const value = unwrap(node);

    if (ts.isConditionalExpression(value)) {
      return [
        ...values(value.whenTrue, seen),
        ...values(value.whenFalse, seen),
      ];
    }

    if (isAlternative(value)) {
      return [...values(value.left, seen), ...values(value.right, seen)];
    }

    if (ts.isIdentifier(value)) {
      return resolve(value, seen, values, value);
    }

    return [value];
  };

  const lists = (
    node: ts.Expression,
    seen: ReadonlySet<ts.Node>,
  ): ts.Expression[][] => {
    const value = unwrap(node);

    if (ts.isConditionalExpression(value)) {
      return [...lists(value.whenTrue, seen), ...lists(value.whenFalse, seen)];
    }

    if (isAlternative(value)) {
      return [...lists(value.left, seen), ...lists(value.right, seen)];
    }

    if (ts.isIdentifier(value)) {
      return resolve(value, seen, lists, [value]);
    }

    if (!ts.isArrayLiteralExpression(value)) {
      return [[value]];
    }

    let partial: ts.Expression[][] = [[]];

    for (const element of value.elements) {
      const choices = ts.isSpreadElement(element)
        ? lists(element.expression, seen)
        : values(element, seen).map((one) => [one]);

      partial = partial
        .flatMap((head) => choices.map((tail) => [...head, ...tail]))
        .slice(0, MAX_ARGUMENT_LISTS);
    }

    return partial;
  };

  const literal = (node: ts.Expression): string | null => {
    const value = unwrap(node);

    if (
      ts.isStringLiteral(value) ||
      ts.isNoSubstitutionTemplateLiteral(value)
    ) {
      return value.text;
    }

    if (ts.isTemplateExpression(value)) {
      return `${value.head.text}${ATTACHED_VALUE}`;
    }

    return null;
  };

  const isConnection = (node: ts.Expression): boolean => {
    const value = unwrap(node);

    if (ts.isIdentifier(value)) {
      const declarations = declarationsOf(value);

      return declarations.length > 0 && declarations.every(isConnectionBinding);
    }

    if (
      !ts.isPropertyAccessExpression(value) ||
      value.name.text !== "connection"
    ) {
      return false;
    }

    const owner = unwrap(value.expression);

    if (isPsqlConnectionCall(owner)) {
      return true;
    }

    if (!ts.isIdentifier(owner)) {
      return false;
    }

    const declarations = declarationsOf(owner);

    return declarations.length > 0 && declarations.every(builtByPsqlConnection);
  };

  const problems: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;

      let name = "";

      if (ts.isIdentifier(callee)) {
        name = callee.text;
      } else if (ts.isPropertyAccessExpression(callee)) {
        name = callee.name.text;
      }

      const [program, list] = node.arguments;

      if (CHILD_STARTERS.has(name) && program && list && startsPsql(program)) {
        const line =
          parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;

        for (const argumentList of lists(list, new Set())) {
          const found = databaseArgumentOf(argumentList, literal);

          if (found && !(found.element && isConnection(found.element))) {
            problems.push(
              `${file}:${line}: psql's argument ${found.index + 1} is its database argument and is not the connection psqlConnection builds`,
            );
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(parsed);

  return [...new Set(problems)];
}

function testFilesNamingPsql(): string[] {
  return execFileSync(
    "git",
    [
      "grep",
      "-l",
      "-i",
      "psql",
      "--",
      ...["ts", "tsx", "mts", "cts", "js", "mjs", "cjs"].map(
        (extension) => `tests/*.${extension}`,
      ),
    ],
    { encoding: "utf-8" },
  )
    .split("\n")
    .filter(Boolean);
}

describe("no test hands psql a database address among its arguments, where every process list shows the password (AL-2674)", () => {
  it.each([
    ["a URL first", 'spawnSync("psql", [url, "-X"]);'],
    [
      "a URL in an argument list built beforehand",
      'const args = [targetUrl, "-X"];\nspawnSync(psqlBin, args);',
    ],
    [
      "a URL behind a spread in either branch",
      'const args = [url, "-X"];\nspawnSync(PSQL, file ? [...args, "-f", file] : [...args]);',
    ],
    [
      "a psql program held in a parameter's default",
      'const run = (file, bin = psqlBin) => spawn(bin, [ADMIN_URL, "-f", file]);',
    ],
    [
      "a URL object's string",
      'spawnSync(process.env.PSQL_BIN?.trim() || "psql", [this.url.toString(), "-X"]);',
    ],
    ["a URL after -d", 'spawnSync("psql", ["-X", "-d", databaseUrl]);'],
    [
      "a literal address",
      'execFileSync("psql", ["postgresql://u:p@127.0.0.1/db", "-c", "select 1"]);',
    ],
    [
      "an address under a neutral name (PR 3028 review, note 7)",
      'spawnSync("psql", [target, "-X"]);',
    ],
    [
      "a neutral name after --dbname (note 7)",
      'spawnSync("psql", ["-X", "--dbname", db]);',
    ],
    [
      "a database name after an option's value (note 7)",
      'spawnSync("psql", ["-c", "select 1", "postgres"]);',
    ],
    [
      "the name connection bound to something psqlConnection did not build (note 7)",
      'const connection = process.env.DATABASE_URL!;\nspawnSync("psql", [connection, "-X"]);',
    ],
    [
      "an argument list this check cannot read (note 7)",
      'const run = (args: string[]) => spawnSync("psql", args);',
    ],
  ])("refuses %s", (_case, source) => {
    expect(psqlAddressArguments("tests/x/planted.ts", source)).toHaveLength(1);
  });

  it.each([
    [
      "the connection psqlConnection builds, with the password in its environment",
      'const { connection, env } = psqlConnection(url);\nspawnSync("psql", [connection, "-X"], { env });',
    ],
    [
      "psql inside a container, reached with no address",
      'spawnSync("docker", ["exec", id, "psql", "-U", "postgres"]);',
    ],
    ["a version check", 'spawnSync(PSQL, ["--version"]);'],
    [
      "the connection read from the object psqlConnection returns",
      'const conn = psqlConnection(url);\nspawnSync("psql", [conn.connection, "-X"], { env: conn.env });',
    ],
    [
      "the connection bound under another name, after -d",
      'const { connection: target, env } = psqlConnection(url);\nspawnSync("psql", ["-X", "-q", "-d", target, "-f", "-"], { env });',
    ],
    [
      "the connection first, then options a caller hands in",
      'const { connection, env } = psqlConnection(url);\nconst run = (args: string[]) => spawnSync("psql", [connection, "-X", ...args], { env });',
    ],
  ])("accepts %s", (_case, source) => {
    expect(psqlAddressArguments("tests/x/planted.ts", source)).toEqual([]);
  });

  it("names the file, the line and the argument's position, never the argument, which can hold a password (PR 3028 review, note 11)", () => {
    const problems = psqlAddressArguments(
      "tests/x/planted.ts",
      'const a = 1;\nexecFileSync("psql", ["-X", "postgresql://u:secret-word@127.0.0.1/db"]);',
    );

    expect(problems).toEqual([
      "tests/x/planted.ts:2: psql's argument 2 is its database argument and is not the connection psqlConnection builds",
    ]);
    expect(problems.join("\n")).not.toContain("secret-word");
  });

  it("every test file that starts psql hands it the connection psqlConnection builds (scripts/lib/psql.mjs), never an address", () => {
    const files = testFilesNamingPsql();
    expect(files.length).toBeGreaterThan(20);
    expect(
      files.flatMap((file) =>
        psqlAddressArguments(file, readFileSync(file, "utf-8")),
      ),
    ).toEqual([]);
  });
});

// Review N2: the remaining outlier keeps its own check for now, so the documents
// an operator reads say the check is weaker than the release job's and what
// to set by hand on a hosted address.
describe("the outliers' operator documents (review N2)", () => {
  it.each([
    ["docs/ops/document-cutover/reset-rebuild.md", /NODE_EXTRA_CA_CERTS/],
    [
      "docs/ops/document-cutover/rollback-before-first-canonical-write.md",
      /NODE_EXTRA_CA_CERTS/,
    ],
  ])("%s warns, and says what to set", (file, ca) => {
    const text = readFileSync(file, "utf-8");
    expect(text).toMatch(/weaker than the release job's/);
    expect(text).toContain("release-job.md");
    expect(text).toContain("sslmode=verify-full");
    expect(text).toMatch(ca);
  });

  // The gate pins each procedure's version and digest; an edit must move both.
  it("leaves the document gate's pinned procedures equal to the committed documents", async () => {
    const { createHash } = await import("node:crypto");

    const gate = readFileSync(
      "scripts/document-cutover/assess-document-cutover.ts",
      "utf-8",
    );

    for (const [name, file] of [
      ["RESET_PROCEDURE", "docs/ops/document-cutover/reset-rebuild.md"],
      [
        "ROLLBACK_PROCEDURE",
        "docs/ops/document-cutover/rollback-before-first-canonical-write.md",
      ],
    ] as const) {
      const block = gate.slice(
        gate.indexOf(`const ${name} = {`),
        gate.indexOf("};", gate.indexOf(`const ${name} = {`)),
      );

      const text = readFileSync(file, "utf-8");

      const digest = createHash("sha256")
        .update(JSON.stringify(text), "utf-8")
        .digest("hex");

      expect(block, name).toContain(`"${digest}"`);
      const version = /\*\*Procedure version:\*\* (\d+)/.exec(text)?.[1];
      expect(block, name).toContain(`pinnedVersion: "${version}"`);
    }
  });
});
