import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  DONORS,
  FAILING_FORMS,
  kinds,
  migrationsRepo,
  removeTempDirs,
  repoRoot,
  tempDirs,
  verifyNew,
} from "./support/migration-lock-fixtures";
import {
  findLockHazards,
  hasLockReviewedAnnotation,
} from "../../../scripts/lib/migration-locks.mjs";
import { verifyMigrationExpandOnly } from "../../../scripts/verify/migration-expand-only.mjs";

const violations = z.array(
  z.looseObject({
    kind: z.string(),
    line: z.number().int(),
  }),
);

const lockViolations = z.array(
  z.looseObject({
    file: z.string(),
    kind: z.string(),
    line: z.number().int(),
    table: z.string(),
  }),
);

afterEach(removeTempDirs);

describe("SET NOT NULL behind a validated check", () => {
  const ADD_CHECK =
    "ALTER TABLE public.donors ADD CONSTRAINT donors_email_not_null CHECK (email IS NOT NULL) NOT VALID;\n";

  const VALIDATE =
    "ALTER TABLE public.donors VALIDATE CONSTRAINT donors_email_not_null;\n";

  const SET_NOT_NULL =
    "ALTER TABLE public.donors ALTER COLUMN email SET NOT NULL;\n";

  it("passes when the same file validates the check first", () => {
    expect(kinds(ADD_CHECK + VALIDATE + SET_NOT_NULL)).toEqual([]);
  });

  it("passes when an earlier migration added and validated the check", () => {
    const { result, output } = verifyNew(SET_NOT_NULL, {
      "20270201010000_add_check.sql": ADD_CHECK,
      "20270202010000_validate_check.sql": VALIDATE,
    });

    expect(output).toBe("");
    expect(result.ok).toBe(true);
  });

  it("passes when an earlier migration added the check and this one validates it", () => {
    const { result } = verifyNew(VALIDATE + SET_NOT_NULL, {
      "20270201010000_add_check.sql": ADD_CHECK,
    });

    expect(result.ok).toBe(true);
  });

  it.each([
    [
      "the check was never validated",
      { "20270201010000_add_check.sql": ADD_CHECK },
      SET_NOT_NULL,
    ],
    [
      "the check is on another column",
      {
        "20270201010000_add_check.sql": ADD_CHECK.replace(
          "(email IS",
          "(phone IS",
        ),
      },
      VALIDATE + SET_NOT_NULL,
    ],
    [
      "the check is on another table",
      {
        "20270201010000_add_check.sql": ADD_CHECK.replaceAll(
          "public.donors",
          "public.parties",
        ),
      },
      VALIDATE + SET_NOT_NULL,
    ],
    [
      "the check says more than IS NOT NULL",
      {
        "20270201010000_add_check.sql": ADD_CHECK.replace(
          "(email IS NOT NULL)",
          "(email IS NOT NULL OR archived)",
        ),
      },
      VALIDATE + SET_NOT_NULL,
    ],
    [
      "the check was dropped",
      {
        "20270201010000_add_check.sql": ADD_CHECK + VALIDATE,
        "20270202010000_drop.sql":
          "ALTER TABLE public.donors DROP CONSTRAINT IF EXISTS donors_email_not_null;\n",
      },
      SET_NOT_NULL,
    ],
    [
      "the validation comes after SET NOT NULL",
      { "20270201010000_add_check.sql": ADD_CHECK },
      SET_NOT_NULL + VALIDATE,
    ],
  ])("fails when %s", (_case, earlier, sql) => {
    const { result } = verifyNew(sql, earlier);
    expect(result.ok).toBe(false);
    expect(
      lockViolations.parse(result.lockViolations).map((v) => v.kind),
    ).toEqual(["SET_NOT_NULL_SCANS"]);
  });
});

describe("the LOCK-REVIEWED header", () => {
  const VALID =
    "-- LOCK-REVIEWED: issue=AL-2671 the table is empty until the production rebuild\n";

  it.each(FAILING_FORMS)(
    "excuses the reviewed lock independently of any destructive change for %s",
    (_case, sql) => {
      expect(hasLockReviewedAnnotation(VALID + sql)).toBe(true);
      const dropsIndex = sql.startsWith("DROP INDEX CONCURRENTLY");

      const expand =
        "-- EXPAND-EXCEPTION: the state index is unused issue=AL-2671\n";

      const statements = dropsIndex
        ? [VALID + sql, expand + sql, expand + VALID + sql]
        : [VALID + sql];

      const results = statements.map(
        (statement) => verifyNew(statement).result,
      );

      const [reviewed] = results;
      assert.isDefined(reviewed);
      expect(reviewed.lockViolations).toEqual([]);
      expect(results.map((entry) => entry.ok)).toEqual(
        dropsIndex ? [false, false, true] : [true],
      );
      expect(reviewed.violations).toHaveLength(dropsIndex ? 1 : 0);
      expect(reviewed.violations).toMatchObject(
        dropsIndex ? [{ kind: "DROP_INDEX", line: 2 }] : [],
      );
      expect(
        reviewed.violations.map((entry) =>
          z.string().parse(entry.detail).includes("public.donors_state_idx"),
        ),
      ).toEqual(dropsIndex ? [true] : []);
    },
  );

  it.each([
    ["no reason", "-- LOCK-REVIEWED: issue=AL-2671\n"],
    [
      "no issue",
      "-- LOCK-REVIEWED: the table is empty until the production rebuild\n",
    ],
    [
      "an issue key of another form",
      "-- LOCK-REVIEWED: issue=2671 the table is empty\n",
    ],
    ["nothing", "-- LOCK-REVIEWED:\n"],
  ])("does not count a header with %s, and says so", (_case, header) => {
    for (const [, sql] of FAILING_FORMS) {
      expect(hasLockReviewedAnnotation(header + sql), sql).toBe(false);
      const { result, output } = verifyNew(header + sql);
      expect(result.ok, sql).toBe(false);
      expect(result.lockViolations.length, sql).toBeGreaterThan(0);
      expect(output, sql).toContain("LOCK-REVIEWED line does not count");
    }
  });

  it("counts only a header among the comments before the first statement", () => {
    const sql = `-- Adds a city index.\n${
      VALID
    }CREATE INDEX donors_city_idx ON public.donors (city);\n`;

    expect(hasLockReviewedAnnotation(sql)).toBe(true);

    const late = `CREATE INDEX donors_city_idx ON public.donors (city);\n${VALID}`;

    expect(hasLockReviewedAnnotation(late)).toBe(false);
    expect(verifyNew(late).output).toContain(
      "LOCK-REVIEWED line does not count",
    );
  });

  it("is not the expand-only exception, and neither header stands in for the other", () => {
    const expand =
      "-- EXPAND-EXCEPTION: rebuild the index issue=AL-2671\nCREATE INDEX donors_city_idx ON public.donors (city);\n";

    expect(verifyNew(expand).result.ok).toBe(false);
    const reviewed = `${VALID}ALTER TABLE public.donors DROP COLUMN legacy;\n`;
    const { result } = verifyNew(reviewed);
    expect(result.ok).toBe(false);
    expect(violations.parse(result.violations).map((v) => v.kind)).toEqual([
      "DROP_COLUMN",
    ]);
    expect(result.lockViolations).toEqual([]);
  });

  it("asks for both headers before a column of a listed table changes its type", () => {
    const change =
      "ALTER TABLE public.donations ALTER COLUMN amount TYPE numeric(14,2);\n";

    const expand = "-- EXPAND-EXCEPTION: widen the amount issue=AL-2671\n";
    const expandOnly = verifyNew(expand + change).result;
    expect(expandOnly.ok).toBe(false);
    expect(expandOnly.violations).toEqual([]);
    expect(
      lockViolations
        .parse(expandOnly.lockViolations)
        .map((v) => [v.kind, v.table]),
    ).toEqual([["COLUMN_TYPE_REWRITES_TABLE", "public.donations"]]);
    const reviewedOnly = verifyNew(VALID + change).result;
    expect(reviewedOnly.ok).toBe(false);
    expect(
      violations.parse(reviewedOnly.violations).map((v) => v.kind),
    ).toEqual(["ALTER_COLUMN_TYPE"]);
    expect(verifyNew(expand + VALID + change).result.ok).toBe(true);
  });

  it("prints every finding a valid header excuses, marked as reviewed, and counts them", () => {
    const { dir, paths } = migrationsRepo({
      "20270301010000_city_index.sql": `${
        VALID
      }CREATE INDEX donors_city_idx ON public.donors (city);\nUPDATE public.posted_gifts SET fund_id = NULL;\n`,
    });

    const file = paths["20270301010000_city_index.sql"];
    assert.isDefined(file);
    const logs: string[] = [];
    const errors: string[] = [];

    const result = verifyMigrationExpandOnly({
      files: [file],
      repoRoot: dir,
      log: (line: string) => {
        logs.push(line);
      },
      error: (line: string) => {
        errors.push(line);
      },
    });

    expect(result.ok).toBe(true);
    expect(errors).toEqual([]);
    expect(
      result.reviewedLocks.map((v: { line: number; kind: string }) => [
        v.line,
        v.kind,
      ]),
    ).toEqual([
      [2, "INDEX_NOT_CONCURRENT"],
      [3, "UPDATE_IN_MIGRATION"],
    ]);
    const output = logs.join("\n");
    expect(output).toContain(VALID.trim());
    expect(output).toContain(
      `${file}:2 [INDEX_NOT_CONCURRENT] public.donors: `,
    );
    expect(output).toContain(
      `${file}:3 [UPDATE_IN_MIGRATION] public.posted_gifts: `,
    );
    expect(output.match(/\(reviewed\)/g)).toHaveLength(2);
    expect(output).toContain(
      "0 lock findings; 2 excused by a LOCK-REVIEWED header",
    );
  });

  it.each([
    [
      "on its own line inside a block comment",
      "/*\n-- LOCK-REVIEWED: issue=AL-2671 the table is empty until the production rebuild\n*/\n",
      "it is inside a /* */ block comment",
    ],
    [
      "inside a one-line block comment",
      "/* LOCK-REVIEWED: issue=AL-2671 the table is empty until the production rebuild */\n",
      "it is inside a /* */ block comment",
    ],
    [
      "after a leading block comment",
      "/* Adds a city index. */\n-- LOCK-REVIEWED: issue=AL-2671 the table is empty until the production rebuild\n",
      "it comes after a /* */ block comment",
    ],
  ])("says what is wrong with a header %s", (_case, header, reason) => {
    const sql = `${header}CREATE INDEX donors_city_idx ON public.donors (city);\n`;
    expect(hasLockReviewedAnnotation(sql)).toBe(false);
    const { result, output } = verifyNew(sql);
    expect(result.ok).toBe(false);
    expect(output).toContain(`LOCK-REVIEWED line does not count: ${reason}`);
    expect(output).not.toContain("after the first statement");
  });
});

describe("the lock check in the migration lint", () => {
  it("fails a new migration and names the file, the line, the kind, the table and both ways out", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "migration-lock-cli-"));
    tempDirs.push(dir);
    const file = path.join(dir, "20270301010000_city_index.sql");
    writeFileSync(
      file,
      "-- Adds a city index.\nCREATE INDEX donors_city_idx ON public.donors (city);\n",
    );

    const cli = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, "scripts/verify/migration-expand-only.mjs"),
        "--files",
        file,
      ],
      { cwd: repoRoot, encoding: "utf-8" },
    );

    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain(
      `${file}:2 [INDEX_NOT_CONCURRENT] public.donors`,
    );
    expect(cli.stderr).toContain("CREATE INDEX CONCURRENTLY");
    expect(cli.stderr).toContain("DROP INDEX CONCURRENTLY IF EXISTS");
    expect(cli.stderr).toContain("-- LOCK-REVIEWED: issue=AL-#### <reason>");
    expect(cli.stderr).toContain('supabase/AGENTS.md, "Locks on large tables"');
  });

  it("judges only the new migrations and reports both checks' findings together", () => {
    const { result, output } = verifyNew(
      "BEGIN;\nALTER TABLE public.donors DROP COLUMN legacy;\nUPDATE public.donors SET status = 'x';\nCOMMIT;\n",
      {
        "20270201010000_old.sql":
          "CREATE INDEX donors_city_idx ON public.donors (city);\n",
      },
    );

    expect(result.ok).toBe(false);
    expect(result.checkedFiles).toBe(1);
    expect(
      violations.parse(result.violations).map((v) => [v.line, v.kind]),
    ).toEqual([[2, "DROP_COLUMN"]]);
    expect(
      lockViolations
        .parse(result.lockViolations)
        .map((v) => [path.basename(v.file), v.line, v.kind, v.table]),
    ).toEqual([["20270301010000_new.sql", 3, "UPDATE_IN_MIGRATION", DONORS]]);
    expect(output).toContain("[DROP_COLUMN]");
    expect(output).toContain("[UPDATE_IN_MIGRATION] public.donors");
  });

  it("passes a new migration on the safe forms and says it checked it", () => {
    const logs: string[] = [];

    const { dir, paths } = migrationsRepo({
      "20270301010000_city_index.sql":
        "DROP INDEX CONCURRENTLY IF EXISTS public.donors_city_idx;\nCREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);\n",
    });

    const result = verifyMigrationExpandOnly({
      files: Object.values(paths),
      repoRoot: dir,
      log: (line: string) => {
        logs.push(line);
      },
      error: (line: string) => {
        logs.push(line);
      },
    });

    expect(result.ok).toBe(true);
    expect(result.lockViolations).toEqual([]);
    expect(logs.join("\n")).toContain("0 lock findings");
  });

  it("fails the existing concurrent-index migration's shape if it were new, which only age lets through", () => {
    const sql = execFileSync(
      "git",
      [
        "show",
        "HEAD:supabase/migrations/20260704140000_donor_matching_merge_candidates.sql",
      ],
      { cwd: repoRoot, encoding: "utf-8" },
    );

    expect(
      violations.parse(findLockHazards(sql)).map((f) => [f.line, f.kind]),
    ).toEqual([
      [13, "CONCURRENT_INDEX_NOT_ALONE"],
      [13, "CONCURRENT_INDEX_IF_NOT_EXISTS"],
      [16, "CONCURRENT_INDEX_NOT_ALONE"],
      [16, "CONCURRENT_INDEX_IF_NOT_EXISTS"],
      [50, "CONSTRAINT_VALIDATES_IN_PLACE"],
      [62, "CONSTRAINT_VALIDATES_IN_PLACE"],
      [101, "CONSTRAINT_VALIDATES_IN_PLACE"],
      [113, "CONSTRAINT_VALIDATES_IN_PLACE"],
      [159, "CONSTRAINT_VALIDATES_IN_PLACE"],
      [171, "CONSTRAINT_VALIDATES_IN_PLACE"],
    ]);
  });
});
