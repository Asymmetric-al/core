import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  MAX_LOCK_TIMEOUT_MS,
  RULES_CUTOFF,
  checkMigrationFileRules,
  lockTimeoutProblems,
  recoveryProblems,
  runsOwnTransaction,
} from "../../../scripts/verify/migration-file-rules.mjs";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const problems = z.array(
  z.object({ line: z.number().int(), detail: z.string() }),
);

const VERSION = "20270301010000";

const PROSE_RECOVERY = [
  "-- Recovery. Nothing here is written to run twice: a run lost between its",
  "-- COMMIT and its ledger row stops on the next run at its first ALTER TABLE",
  "-- (the column exists, 42701). This file has committed when this read-only",
  "-- check is true: SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE",
  "-- attrelid = 'public.gifts'::regclass AND attname = 'note' AND NOT",
  '-- attisdropped). Then follow the steps of docs/ops/release-job.md, "If the',
  '-- migration committed but its ledger row is missing", with this check and',
  `-- this file's version, ${VERSION}, in place of the section's own.`,
];

const BLOCK_RECOVERY = [
  "-- Recovery. Every statement is CREATE OR REPLACE and runs again unchanged.",
  "-- This file has committed when this read-only check returns true:",
  "-- Check begins",
  "--   SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.f()'::pg_catalog.regprocedure), 'v2') > 0 AS committed;",
  "-- Check ends",
  '-- Then follow docs/ops/release-job.md, "If the migration committed but its',
  `-- ledger row is missing", with this check and this file's version, ${VERSION}.`,
];

const BODY = [
  "BEGIN;",
  "SET LOCAL lock_timeout = '5s';",
  "ALTER TABLE public.gifts ADD COLUMN note text;",
  "COMMIT;",
];

function file(...parts: string[][]) {
  return `${parts.flat().join("\n")}\n`;
}

function recovery(sql: string, version = VERSION) {
  return problems.parse(recoveryProblems(sql, version));
}

function lockTimeout(sql: string) {
  return problems.parse(lockTimeoutProblems(sql));
}

function only(found: z.infer<typeof problems>) {
  expect(found).toHaveLength(1);
  const [problem] = found;

  if (!problem) {
    throw new Error("expected exactly one problem");
  }

  return problem;
}

describe("AL-2671 FR-25: a migration that runs its own transaction names its recovery", () => {
  it("knows a file that runs its own BEGIN ... COMMIT from one that does not", () => {
    expect(runsOwnTransaction(file(BODY))).toBe(true);
    expect(runsOwnTransaction("START TRANSACTION;\nSELECT 1;\nCOMMIT;\n")).toBe(
      true,
    );
    expect(
      runsOwnTransaction("ALTER TABLE public.gifts ADD COLUMN n text;\n"),
    ).toBe(false);
    expect(
      runsOwnTransaction(
        "DO $$\nBEGIN\n  PERFORM 1;\nEND $$;\nCREATE FUNCTION public.f() RETURNS int LANGUAGE plpgsql AS $f$ BEGIN RETURN 1; END $f$;\n",
      ),
    ).toBe(false);
    expect(
      runsOwnTransaction(
        "CREATE FUNCTION public.f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; END;\n",
      ),
    ).toBe(false);
    expect(
      runsOwnTransaction(
        "-- BEGIN;\nDROP INDEX CONCURRENTLY IF EXISTS public.i;\nCREATE INDEX CONCURRENTLY i ON public.t (a);\n",
      ),
    ).toBe(false);
  });

  it.each([
    ["the prose form", PROSE_RECOVERY],
    ["the Check begins ... Check ends form", BLOCK_RECOVERY],
    [
      "a prose read-only CTE",
      [
        "-- Recovery. A second run stops at its first ALTER TABLE (42701).",
        "-- Committed when: WITH present AS (SELECT 1 FROM pg_catalog.pg_attribute",
        "-- WHERE attrelid = 'public.gifts'::regclass AND attname = 'note')",
        "-- SELECT EXISTS (SELECT 1 FROM present); follow docs/ops/release-job.md",
        `-- with this file's version, ${VERSION}.`,
      ],
    ],
    [
      "a prose SELECT NOT function check",
      [
        "-- Recovery. A second run stops at REVOKE SELECT (42501).",
        "-- Committed when: SELECT NOT has_table_privilege('anon', 'public.gifts', 'SELECT').",
        `-- Follow docs/ops/release-job.md with version ${VERSION}.`,
      ],
    ],
    [
      "a prose SELECT ... FROM pg_class boolean expression check",
      [
        "-- Recovery. A second run stops at ALTER TABLE (42710).",
        "-- Committed when: SELECT relrowsecurity AND relforcerowsecurity FROM pg_class",
        `-- WHERE oid = 'public.gifts'::regclass. Version ${VERSION}.`,
      ],
    ],
    [
      "a prose SELECT regclass literal check",
      [
        "-- Recovery. A second run stops at CREATE TABLE (42P07).",
        "-- Committed when: SELECT 'public.gifts'::regclass IS NOT NULL.",
        `-- Follow docs/ops/release-job.md with version ${VERSION}.`,
      ],
    ],
    [
      "a paragraph that leaves the version to the file's own name",
      [
        "-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.",
        "-- This file has committed when this read-only check is true:",
        "--   SELECT to_regclass('public.gift_notes') IS NOT NULL;",
        `-- Down: rollback_${VERSION}_gift_notes.sql, only while the table is empty.`,
      ],
    ],
    [
      "a paragraph that says running the file again changes nothing",
      [
        "-- Recovery. If the connection is lost, run:",
        "--   SELECT to_regprocedure('private.gift_history(uuid,uuid)') IS NOT NULL;",
        "-- false: nothing was applied, run the file again. true: it committed; running",
        "-- it again changes nothing.",
      ],
    ],
    [
      "a paragraph that points at the check block above it",
      [
        "-- Read-only check:",
        "-- Check begins",
        "-- SELECT to_regprocedure('public.gift_page(text)') IS NOT NULL;",
        "-- Check ends",
        "-- Expected: true.",
        "--",
        "-- Recovery. One transaction: the check above answers true or nothing was",
        "-- created. A second run stops at the first CREATE FUNCTION (42723).",
      ],
    ],
    [
      "a paragraph that points at the checks above it",
      [
        "-- Check begins",
        "-- SELECT to_regprocedure('public.gift_page(text)') IS NOT NULL;",
        "-- Check ends",
        "--",
        "-- Recovery. One transaction: the checks above answer true or nothing was",
        "-- created. A second run stops at the first CREATE FUNCTION (42723).",
      ],
    ],
  ])("accepts %s", (_case, header) => {
    expect(
      recovery(file(["-- A migration.", "--"], header, [""], BODY)),
    ).toEqual([]);
  });

  it("names each fact that is missing", () => {
    const missing = only(recovery(file(["-- A migration."], BODY)));
    expect(missing.line).toBe(1);
    expect(missing.detail).toContain('no "Recovery." paragraph');

    const withoutRerun = PROSE_RECOVERY.map((line) =>
      line
        .replace(
          "Nothing here is written to run twice: a run lost between its",
          "A run lost between its",
        )
        .replace(
          "COMMIT and its ledger row stops on the next run at its first ALTER TABLE",
          "COMMIT and its ledger row leaves the column",
        )
        .replace("(the column exists, 42701).", "in place."),
    );

    expect(only(recovery(file(withoutRerun, BODY))).detail).toContain(
      "where a second run fails",
    );

    const withoutCheck = [
      "-- Recovery. A second run stops at its first ALTER TABLE (42701). Look at",
      `-- the table to see whether it committed; this file's version is ${VERSION}.`,
    ];

    expect(only(recovery(file(withoutCheck, BODY))).detail).toContain(
      "read-only check",
    );
  });

  it.each([
    "rollback_20270201010000_gift_notes.sql",
    "20270201010000_gift_notes.sql",
  ])("refuses a paragraph copied from another file, named %s", (named) => {
    const copied = [
      "-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.",
      "-- This file has committed when this read-only check is true:",
      "--   SELECT to_regclass('public.gift_notes') IS NOT NULL;",
      `-- Down: ${named}, only while the table is empty.`,
    ];

    const { detail } = only(recovery(file(copied, BODY)));
    expect(detail).toContain("20270201010000");
    expect(detail).toContain(VERSION);
  });

  it("accepts a paragraph that names another file's version beside its own", () => {
    const both = [
      "-- Recovery. After 20270201010000, a second run stops at CREATE TABLE (42P07).",
      "-- Committed when: SELECT to_regclass('public.gift_notes') IS NOT NULL.",
      `-- Down: rollback_${VERSION}_gift_notes.sql.`,
    ];

    expect(recovery(file(both, BODY))).toEqual([]);
  });

  it("does not take a check block for another purpose as the recovery check", () => {
    const beforeRelease = [
      "-- Count the duplicates before the release.",
      "-- Check begins",
      "-- SELECT count(*) = 0 FROM public.gifts WHERE note IS NULL;",
      "-- Check ends",
      "--",
      "-- Recovery. A second run stops at its first ALTER TABLE (42701).",
      `-- This file's version is ${VERSION}.`,
    ];

    expect(only(recovery(file(beforeRelease, BODY))).detail).toContain(
      "gives no read-only check",
    );
  });

  it("refuses another file's version and a check that writes", () => {
    const copied = PROSE_RECOVERY.map((line) =>
      line.replace(VERSION, "20270201010000"),
    );

    const { detail } = only(recovery(file(copied, BODY)));
    expect(detail).toContain("20270201010000");
    expect(detail).toContain(VERSION);

    const writing = BLOCK_RECOVERY.map((line) =>
      line.startsWith("--   SELECT")
        ? "--   UPDATE public.gifts SET note = 'x' RETURNING true;"
        : line,
    );

    expect(only(recovery(file(writing, BODY))).detail).toContain(
      "read-only check",
    );

    const selectThenWrite = BLOCK_RECOVERY.map((line) =>
      line.startsWith("--   SELECT")
        ? `${line} DELETE FROM public.gifts;`
        : line,
    );

    expect(only(recovery(file(selectThenWrite, BODY))).detail).toContain(
      "read-only check",
    );

    const proseCteWrite = [
      "-- Recovery. A second run stops at its first ALTER TABLE (42701).",
      "-- Committed when: WITH cleared AS (DELETE FROM public.gifts RETURNING id)",
      "-- SELECT count(*) = 0 FROM cleared; follow docs/ops/release-job.md with",
      `-- this file's version, ${VERSION}.`,
    ];

    expect(only(recovery(file(proseCteWrite, BODY))).detail).toContain(
      "writes or locks",
    );

    const proseWordSelectOnly = [
      "-- Recovery. A second run stops at its first CREATE POLICY (42710), the",
      `-- staff SELECT policy. This file's version is ${VERSION}.`,
    ];

    expect(only(recovery(file(proseWordSelectOnly, BODY))).detail).toContain(
      "read-only check",
    );

    const proseSelectPolicyCode = [
      "-- Recovery. A second run stops at the staff SELECT policy (42710). Follow",
      `-- docs/ops/release-job.md with this file's version, ${VERSION}.`,
    ];

    expect(only(recovery(file(proseSelectPolicyCode, BODY))).detail).toContain(
      "read-only check",
    );

    const proseSelectPolicyFromTable = [
      "-- Recovery. A second run stops at dropping the staff SELECT policy from public.gifts (42704).",
      `-- Follow docs/ops/release-job.md with this file's version, ${VERSION}.`,
    ];

    expect(
      only(recovery(file(proseSelectPolicyFromTable, BODY))).detail,
    ).toContain("read-only check");

    const proseSelectPrivilegeFromTable = [
      "-- Recovery. A second run stops at REVOKE (42501) after taking the SELECT privilege from public.gifts.",
      `-- Follow docs/ops/release-job.md with version ${VERSION}.`,
    ];

    expect(
      only(recovery(file(proseSelectPrivilegeFromTable, BODY))).detail,
    ).toContain("read-only check");

    const proseLowerSelectFromTable = [
      "-- Recovery. Tenants select rows from public.gifts under row security; a second run stops at CREATE POLICY (42710).",
      `-- Follow docs/ops/release-job.md with version ${VERSION}.`,
    ];

    expect(
      only(recovery(file(proseLowerSelectFromTable, BODY))).detail,
    ).toContain("read-only check");

    const proseGrantSelectColumns = [
      "-- Recovery. A second run runs again: GRANT SELECT (id, tenant_id) ON public.gifts",
      `-- is idempotent. Follow docs/ops/release-job.md with version ${VERSION}.`,
    ];

    expect(
      only(recovery(file(proseGrantSelectColumns, BODY))).detail,
    ).toContain("read-only check");

    const proseSelectFromEnglish = [
      '-- Recovery. A second run stops at ALTER TABLE. Select "Development" from the',
      `-- project list first, and tenants select rows from their own organization. ${VERSION}.`,
    ];

    expect(only(recovery(file(proseSelectFromEnglish, BODY))).detail).toContain(
      "read-only check",
    );

    const proseWriteAfterSemicolon = [
      "-- Recovery. A second run stops at ALTER TABLE (42701).",
      "-- Committed when: SELECT 1 FROM public.gifts; DELETE FROM public.gifts;",
      `-- Follow docs/ops/release-job.md with version ${VERSION}.`,
    ];

    expect(
      only(recovery(file(proseWriteAfterSemicolon, BODY))).detail,
    ).toContain("writes or locks");

    const proseRevokeSelectFrom = [
      "-- Recovery. A second run stops at REVOKE SELECT ON public.gifts FROM",
      `-- authenticated. Follow docs/ops/release-job.md with version ${VERSION}.`,
    ];

    expect(only(recovery(file(proseRevokeSelectFrom, BODY))).detail).toContain(
      "read-only check",
    );

    const proseSelectBeforeWriteCte = [
      "-- Recovery. A second run stops at the staff SELECT policy (42710).",
      "-- Committed when: WITH cleared AS (DELETE FROM public.gifts RETURNING id)",
      "-- SELECT count(*) = 0 FROM cleared; follow docs/ops/release-job.md with",
      `-- this file's version, ${VERSION}.`,
    ];

    expect(
      only(recovery(file(proseSelectBeforeWriteCte, BODY))).detail,
    ).toContain("writes or locks");

    const writingAbove = [
      "-- Check begins",
      "-- UPDATE public.gifts SET note = 'x' RETURNING (SELECT true);",
      "-- Check ends",
      "--",
      "-- Recovery. A second run stops at ALTER TABLE (42701); see the check above.",
    ];

    expect(only(recovery(file(writingAbove, BODY))).detail).toContain(
      "writes or locks",
    );

    const unclosedBlock = BLOCK_RECOVERY.filter(
      (line) => !line.includes("Check ends"),
    );

    expect(only(recovery(file(unclosedBlock, BODY))).detail).toContain(
      "Check ends",
    );

    const unclosedBlockWithWriteAfterSemicolon = [
      "-- Recovery. Every statement runs again unchanged.",
      "-- Check begins",
      "--   SELECT 1 FROM pg_catalog.pg_class LIMIT 1;",
      "--   DELETE FROM public.gifts;",
      `-- Version ${VERSION}.`,
    ];

    expect(
      only(recovery(file(unclosedBlockWithWriteAfterSemicolon, BODY))).detail,
    ).toContain("Check ends");

    const blockLockingSelect = BLOCK_RECOVERY.map((line) =>
      line.startsWith("--   SELECT")
        ? "--   SELECT id FROM public.gifts FOR SHARE;"
        : line,
    );

    expect(only(recovery(file(blockLockingSelect, BODY))).detail).toContain(
      "writes or locks",
    );

    const blockSelectInto = BLOCK_RECOVERY.map((line) =>
      line.startsWith("--   SELECT")
        ? "--   SELECT id INTO TEMP TABLE copied_gifts FROM public.gifts;"
        : line,
    );

    expect(only(recovery(file(blockSelectInto, BODY))).detail).toContain(
      "writes or locks",
    );

    const blockAdvisoryXactLock = BLOCK_RECOVERY.map((line) =>
      line.startsWith("--   SELECT")
        ? "--   SELECT pg_advisory_xact_lock(42);"
        : line,
    );

    expect(only(recovery(file(blockAdvisoryXactLock, BODY))).detail).toContain(
      "writes or locks",
    );

    const blockRefresh = BLOCK_RECOVERY.map((line) =>
      line.startsWith("--   SELECT")
        ? "--   SELECT 1; REFRESH MATERIALIZED VIEW public.mv;"
        : line,
    );

    expect(only(recovery(file(blockRefresh, BODY))).detail).toContain(
      "writes or locks",
    );
  });

  it("reads the paragraph only in the header, before the first statement", () => {
    expect(
      only(recovery(file(["-- A migration."], BODY, PROSE_RECOVERY))).detail,
    ).toContain('no "Recovery." paragraph');
  });

  it("does not judge a file that runs no transaction of its own", () => {
    expect(
      recovery(
        "DROP INDEX CONCURRENTLY IF EXISTS public.i;\nCREATE INDEX CONCURRENTLY i ON public.gifts (a);\n",
      ),
    ).toEqual([]);
  });
});

describe("AL-2671 FR-56 (SC-13): a new migration bounds its lock waits", () => {
  it("allows at most five seconds", () => {
    expect(MAX_LOCK_TIMEOUT_MS).toBe(5000);
  });

  it.each([
    ["SET LOCAL after BEGIN", file(BODY)],
    [
      "a session SET before an unwrapped statement",
      "SET lock_timeout = '2s';\nALTER TABLE public.gifts ADD COLUMN note text;\n",
    ],
    [
      "milliseconds and TO",
      "BEGIN;\nSET LOCAL lock_timeout TO '1500ms';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
    ],
    [
      "a bare number of milliseconds",
      "BEGIN;\nSET LOCAL lock_timeout = 5000;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
    ],
    [
      "each transaction its own SET LOCAL",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT 1;\nCOMMIT;\nBEGIN;\nSET LOCAL lock_timeout = '5s';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
    ],
    [
      "a concurrent index file, whose lock blocks no reader or writer",
      "DROP INDEX CONCURRENTLY IF EXISTS public.i;\nCREATE INDEX CONCURRENTLY i ON public.gifts (a);\n",
    ],
    [
      "a ROLLBACK TO SAVEPOINT that restores a bounded lock_timeout",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSAVEPOINT s;\nSET LOCAL lock_timeout = '0';\nROLLBACK TO s;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
    ],
    [
      "a second lock_timeout assignment on the same line that tightens 0 to 5s",
      "BEGIN; SET LOCAL lock_timeout = '0'; SET LOCAL lock_timeout = '5s'; ALTER TABLE public.gifts ADD COLUMN note text; COMMIT;\n",
    ],
    [
      "one millisecond and a quoted lock_timeout identifier",
      "BEGIN;\nSET LOCAL \"lock_timeout\" = '1ms';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
    ],
    [
      "set_config for a different setting such as statement_timeout",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT pg_catalog.set_config('statement_timeout', '30s', true);\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
    ],
  ])("accepts %s", (_case, sql) => {
    expect(lockTimeout(sql)).toEqual([]);
  });

  it.each([
    [
      "no lock_timeout",
      "BEGIN;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      2,
    ],
    [
      "SET LOCAL outside a transaction, which sets nothing",
      "SET LOCAL lock_timeout = '5s';\nALTER TABLE public.gifts ADD COLUMN note text;\n",
      2,
    ],
    [
      "a wait longer than five seconds",
      "BEGIN;\nSET LOCAL lock_timeout = '10s';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      3,
    ],
    [
      "a wait in minutes",
      "BEGIN;\nSET LOCAL lock_timeout = '1min';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      3,
    ],
    [
      "zero, which waits for ever",
      "BEGIN;\nSET LOCAL lock_timeout = 0;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      3,
    ],
    [
      "a SET after the first statement",
      "BEGIN;\nALTER TABLE public.gifts ADD COLUMN note text;\nSET LOCAL lock_timeout = '5s';\nCOMMIT;\n",
      2,
    ],
    [
      "a second transaction without its own SET LOCAL",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT 1;\nCOMMIT;\nBEGIN;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      6,
    ],
    [
      "a RESET that lifts the bound",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nRESET lock_timeout;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "a SAVEPOINT whose SET LOCAL is rolled back before the DDL",
      "BEGIN;\nSAVEPOINT s;\nSET LOCAL lock_timeout = '5s';\nROLLBACK TO SAVEPOINT s;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      5,
    ],
    [
      "a session SET inside a transaction that rolls back before later DDL",
      "BEGIN;\nSET lock_timeout = '5s';\nROLLBACK;\nALTER TABLE public.gifts ADD COLUMN note text;\n",
      4,
    ],
    [
      "a session SET inside a transaction that rolls back with CHAIN",
      "BEGIN;\nSET lock_timeout = '5s';\nROLLBACK AND CHAIN;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "a released savepoint that leaves an unbounded SET LOCAL in force",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSAVEPOINT s;\nSET LOCAL lock_timeout = '0';\nRELEASE SAVEPOINT s;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      6,
    ],
    [
      "a second lock_timeout assignment on the same line that sets 0",
      "BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL lock_timeout = '0'; ALTER TABLE public.gifts ADD COLUMN note text; COMMIT;\n",
      1,
    ],
    [
      "a block comment with an earlier lock_timeout on the same line as an unbounded SET",
      "BEGIN;\n/* SET LOCAL lock_timeout = '5s' */ SET LOCAL lock_timeout = '0';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      3,
    ],
    [
      "unquoted identifiers containing $tag$ before an unbounded lock_timeout and DDL",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT 1 AS a$tag$;\nSET LOCAL lock_timeout = 0;\nALTER TABLE public.donors ADD COLUMN note text;\nSELECT 1 AS b$tag$;\nCOMMIT;\n",
      5,
    ],
    [
      "a sub-millisecond timeout that Postgres rounds to zero",
      "BEGIN;\nSET LOCAL lock_timeout = '0.1ms';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      3,
    ],
    [
      "a half-millisecond timeout that Postgres rounds to zero",
      "BEGIN;\nSET LOCAL lock_timeout = '500us';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      3,
    ],
    [
      "a quoted SET LOCAL lock_timeout = 0 after a bounded lock_timeout",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSET LOCAL \"lock_timeout\" = '0';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "a quoted RESET lock_timeout after a bounded lock_timeout",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nRESET \"lock_timeout\";\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "set_config('lock_timeout', '0', true) after a bounded SET LOCAL",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT set_config('lock_timeout', '0', true);\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "set_config('lock_timeout', '0', false) clearing a session SET lock_timeout",
      "SET lock_timeout = '5s';\nSELECT set_config('lock_timeout', '0', false);\nALTER TABLE public.gifts ADD COLUMN note text;\n",
      3,
    ],
    [
      "pg_catalog.\"set_config\"('lock_timeout', '0', true) after a bounded SET LOCAL",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT pg_catalog.\"set_config\"('lock_timeout', '0', true);\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "a DO block with a quoted body that lifts lock_timeout before later DDL",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nDO 'BEGIN SET LOCAL lock_timeout = 0; END';\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "a DO block that lifts lock_timeout before later DDL",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nDO $$ BEGIN SET LOCAL lock_timeout = 0; END $$;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "a DO block that lifts lock_timeout before DDL inside the same DO block",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nDO $$ BEGIN SET LOCAL lock_timeout = 0; ALTER TABLE public.gifts ADD COLUMN note text; END $$;\nCOMMIT;\n",
      3,
    ],
    [
      "DISCARD ALL after a session SET lock_timeout",
      "SET lock_timeout = '5s';\nDISCARD ALL;\nALTER TABLE public.gifts ADD COLUMN note text;\n",
      3,
    ],
    [
      "a pg_notify paired with another function call in the same SELECT",
      "SELECT pg_notify('pgrst', 'reload schema'), public.some_function();\n",
      1,
    ],
    [
      "a DO block with an E-string escape before lifting lock_timeout",
      "BEGIN;\nSET LOCAL lock_timeout = '5s';\nDO $$ BEGIN PERFORM E'a\\' -- b'; SET LOCAL lock_timeout = 0; END $$;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n",
      4,
    ],
    [
      "a pg_notify whose argument calls another function",
      "SELECT pg_notify('pgrst', public.fn_2());\n",
      1,
    ],
    [
      "a pg_notify whose argument contains a SELECT subquery",
      "SELECT pg_notify('pgrst', (SELECT 'reload schema'));\n",
      1,
    ],
  ])("refuses %s", (_case, sql, line) => {
    const problem = only(lockTimeout(sql));
    expect(problem.line).toBe(line);
    expect(problem.detail).toContain("lock_timeout");
  });
});

describe("the migration file rules over a migrations directory", () => {
  function repo(files: Record<string, string>) {
    const root = mkdtempSync(path.join(os.tmpdir(), "migration-file-rules-"));
    tempDirs.push(root);
    const dir = path.join(root, "supabase", "migrations");
    mkdirSync(dir, { recursive: true });

    for (const [name, sql] of Object.entries(files)) {
      writeFileSync(path.join(dir, name), sql);
    }

    const errors: string[] = [];
    const logs: string[] = [];

    const result = z
      .object({
        ok: z.boolean(),
        checkedFiles: z.number().int(),
        problems: z.array(
          z.object({
            file: z.string(),
            line: z.number().int(),
            detail: z.string(),
          }),
        ),
      })
      .parse(
        checkMigrationFileRules({
          repoRoot: root,
          cutoff: "20270201010000",
          log: (line: string) => {
            logs.push(line);
          },
          error: (line: string) => {
            errors.push(line);
          },
        }),
      );

    return { result, errors: errors.join("\n"), logs: logs.join("\n") };
  }

  const contacts = (sql: string, version = "20270358000000") =>
    repo({ [`${version}_people.sql`]: sql }).result.problems.filter((p) =>
      p.detail.includes("No new inline contact columns, ever"),
    );

  it.each([
    "parties",
    "households",
    "household_members",
    "org_profiles",
    "org_contacts",
    "donors",
    "missionaries",
  ])("rejects new contact fields on %s even with a marker", (table) => {
    const sql = `-- EXPAND-EXCEPTION: issue=AL-609 reason=contact
      ALTER TABLE IF EXISTS ONLY "public"."${table}"
      ADD COLUMN note text DEFAULT 'email', ADD IF NOT EXISTS "workEmail" text,
      ADD COLUMN /* nested /* comment */ */ fax_number varchar(19);`;

    expect(contacts(sql).map((p) => p.detail)).toEqual([
      expect.stringContaining(`${table}.workEmail`),
      expect.stringContaining(`${table}.fax_number`),
    ]);
  });

  it("rejects CREATE TABLE contact columns including postal parts", () => {
    const sql = `CREATE TABLE IF NOT EXISTS donors (
        id uuid primary key, note numeric(8,2), check (note in (1,2)),
        email_normalized text, work_phone text, mobile text, address1 text, street text,
        city text, state text, postal_code text, zip4 text, country_code text, website text,
        constraint email unique (id));`;

    expect(contacts(sql)).toHaveLength(11);
  });

  it("checks static DDL in a migration block and has its own cut-off", () => {
    const sql = `do $ddl$ begin if true then alter table parties add home_address jsonb; end if; end $ddl$;`;
    expect(contacts(sql, "20270357366733")).toEqual([]);
    expect(contacts(sql)).toHaveLength(1);
  });

  it.each([
    '"EMAILAddress"',
    '"HOMEPhone"',
    '"SMSNumber"',
    "emailaddress",
    "phonenumber",
    "streetaddress",
    "line_1",
    "addressline1",
    "work_url",
    "personal_url",
    "company_url",
    "address_state",
    "mailing_state",
    "billing_state",
    "home_state",
    "work_state",
    "state_code",
    "state_province",
    "state",
  ])(
    "rejects inline contact column %s including both rename forms",
    (column) => {
      const sql = `alter table parties add column ${column} text;
      alter table public.donors rename column "Prior Name" to ${column};
      alter table only households rename previous to ${column};`;

      expect(contacts(sql)).toHaveLength(3);
    },
  );

  it("rejects copied columns and reads single-quoted migration blocks", () => {
    const sql = `create table org_profiles (id uuid, like old_org including all);
      do language plpgsql 'begin alter table donors add email text default ''x''; end';
      do $$ begin create table households (like other); end $$;`;

    expect(contacts(sql)).toHaveLength(3);
  });

  it("checks declared columns only, leaving CREATE TABLE AS SELECT and runtime SQL for review", () => {
    expect(
      contacts(`create table donors as select email from old_donors;
      do $$ begin execute 'alter table parties add ' || field_name || ' text'; end $$;`),
    ).toEqual([]);
  });

  it("allows workflow state and renaming a contact field away", () => {
    expect(
      contacts(`alter table parties add workflow_state text, add import_state text, add verification_state text;
      alter table donors rename column phone to reference_key;
      alter table households rename constraint old to work_phone;
      alter table org_contacts rename to company_url;`),
    ).toEqual([]);
  });

  it("permits event times, preferences, non-contact words and other tables", () => {
    expect(
      contacts(`-- alter table donors add email text;
      create table mailing_list(email text);
      create table parties(emailed_at timestamptz, do_not_email boolean, address_verified_at timestamptz,
        receipt_email_frequency text, avatar_url text, telephonebook_id uuid, citizenship text);
      alter table missionaries add constraint fax check (true), add note text default 'alter table donors add phone text';
      create function sample() returns text language sql as $$ select 'create table org_contacts(phone text)' $$;`),
    ).toEqual([]);
  });

  it("permits metadata suffixes while still rejecting actual contact fields", () => {
    expect(
      contacts(`alter table parties
        add column email_opt_in boolean,
        add column sms_opt_in boolean,
        add column email_status text,
        add column email_bounced_at timestamptz,
        add column phone_type text,
        add column country_id uuid,
        add column mobile_app_seen_at timestamptz;`),
    ).toEqual([]);

    const blocked = [
      "email",
      "home_phone",
      "city",
      "postal_code",
      "billing_state",
      "address_line_1",
    ];

    const details = contacts(
      `alter table parties ${blocked.map((name) => `add column ${name} text`).join(", ")};`,
    ).map((p) => p.detail);

    expect(details).toHaveLength(blocked.length);

    for (const [index, name] of blocked.entries()) {
      expect(details[index]).toContain(`parties.${name}`);
    }
  });

  it("judges only forward files newer than the cut-off", () => {
    const bare =
      "BEGIN;\nALTER TABLE public.gifts ADD COLUMN note text;\nCOMMIT;\n";

    const { result, errors } = repo({
      "20270201010000_at_cutoff.sql": bare,
      "rollback_20270301010000_new.sql": bare,
      [`${VERSION}_new.sql`]: bare,
      "20270301020000_index.sql":
        "DROP INDEX CONCURRENTLY IF EXISTS public.i;\nCREATE INDEX CONCURRENTLY i ON public.gifts (a);\n",
      "20270301030000_good.sql": file(
        PROSE_RECOVERY.map((line) => line.replace(VERSION, "20270301030000")),
        BODY,
      ),
    });

    expect(result.ok).toBe(false);
    expect(result.checkedFiles).toBe(3);
    expect(result.problems.map((p) => [p.file, p.line])).toEqual([
      [`supabase/migrations/${VERSION}_new.sql`, 1],
      [`supabase/migrations/${VERSION}_new.sql`, 2],
    ]);
    expect(errors).toContain(`supabase/migrations/${VERSION}_new.sql:1`);
    expect(errors).toContain(
      "If the migration committed but its ledger row is missing",
    );
  });

  it("passes on the repository, and its cut-off is one of the repository's migrations", () => {
    const logs: string[] = [];
    const errors: string[] = [];

    const result = z
      .object({ ok: z.boolean(), checkedFiles: z.number().int() })
      .parse(
        checkMigrationFileRules({
          repoRoot,
          log: (line: string) => {
            logs.push(line);
          },
          error: (line: string) => {
            errors.push(line);
          },
        }),
      );

    expect(errors.join("\n")).toBe("");
    expect(result.ok).toBe(true);
    expect(
      readdirSync(path.join(repoRoot, "supabase", "migrations")).filter(
        (name) => name.startsWith(`${RULES_CUTOFF}_`),
      ),
    ).toHaveLength(1);
  });

  it("runs in CI beside the expand-only check and in the preflight", () => {
    const packageJson = z
      .object({ scripts: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf-8")),
      );

    expect(packageJson.scripts["verify:migration-file-rules"]).toBe(
      "node scripts/verify/migration-file-rules.mjs",
    );

    const steps = Object.values(
      loadWorkflowJobs(".github/workflows/ci.yml"),
    ).map((job) => (job.steps ?? []).map((step) => step.run ?? ""));

    expect(
      steps.some(
        (runs) =>
          runs.includes(
            "bun run verify:migration-expand-only -- --require-base",
          ) && runs.includes("bun run verify:migration-file-rules"),
      ),
    ).toBe(true);

    expect(
      readFileSync(
        path.join(repoRoot, "scripts/verify/ci-preflight.mjs"),
        "utf-8",
      ),
    ).toContain('script: "verify:migration-file-rules"');
  });
});
