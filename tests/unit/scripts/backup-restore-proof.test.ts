import { describe, expect, it } from "vitest";

import {
  buildBackupRestoreSummary,
  dumpDatabase,
  flattenBracketedRuns,
  formatBackupRestoreSummary,
  formatRestoreRehearsal,
  parseRestoreCount,
  runCli,
} from "../../../scripts/verify/backup-restore-proof.mjs";

describe("backup restore proof helpers", () => {
  it("parses restored row-count proof from psql output", () => {
    expect(parseRestoreCount("3|phase11-alpha|phase11-gamma\n")).toEqual({
      rowCount: 3,
      minMarker: "phase11-alpha",
      maxMarker: "phase11-gamma",
    });
  });

  it("rejects a restore with the correct count but changed markers", () => {
    expect(
      buildBackupRestoreSummary({
        sourceContainer: "source",
        targetContainer: "target",
        rowCount: 3,
        minMarker: "corrupted",
        maxMarker: "phase11-gamma",
        dumpFile: "proof.dump",
      }).status,
    ).toBe("failed");
  });

  it("formats isolated restore evidence without production access", () => {
    const summary = buildBackupRestoreSummary({
      sourceContainer: "source",
      targetContainer: "target",
      rowCount: 3,
      minMarker: "phase11-alpha",
      maxMarker: "phase11-gamma",
      dumpFile: "/tmp/proof.dump",
    });

    const report = formatBackupRestoreSummary(summary);

    expect(summary.status).toBe("passed");
    expect(summary.productionTouched).toBe(false);
    expect(summary.scope).toBe("synthetic-transport-smoke");
    expect(report).toContain("does not qualify product migrations");
    expect(report).toContain("Status: PASSED");
    expect(report).toContain("Production touched: no");
  });
});

describe("restore rehearsal of a real database", () => {
  const outcome = {
    status: "failed",
    problems: ["public.funds: 12 rows in the source, 11 in the restored copy"],
    schemaObjects: 9080,
    heads: {
      supabase: { head: null, applied: 0 },
      payload: { head: "20261125_120829_clean_baseline", applied: 6 },
    },
    tables: 298,
    rows: 250,
    rolesWithoutPassword: ["cms_owner", "cms_runtime"],
  };

  it.each([
    "postgresql://postgres:hidden@db.example.test:5432/postgres?sslmode=verify-full",
    "postgresql://postgres:hidden@127.0.0.1:5432/postgres?host=db.example.test",
  ])("refuses to dump a database that is not on this machine", (address) => {
    expect(() => dumpDatabase(address)).toThrow(
      "The restore rehearsal takes a database on this machine only.",
    );
  });

  it("exits with a failure and lists each difference", async () => {
    const lines: string[] = [];

    const code = await runCli(["--database-url-env", "SOURCE"], {
      env: { SOURCE: "postgresql://postgres@127.0.0.1:5432/source" },
      log: (line: string) => {
        lines.push(line);
      },
      rehearse: () => Promise.resolve(outcome),
    });

    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("Status: FAILED");
    expect(lines.join("\n")).toContain(
      "- public.funds: 12 rows in the source, 11 in the restored copy",
    );
  });

  it("says what it does not compare", () => {
    expect(formatRestoreRehearsal(outcome)).toMatch(
      /^Not compared: .*values in the rows.*sequence positions.*comments/m,
    );
  });

  it("says when a ledger is empty instead of naming a head", () => {
    expect(formatRestoreRehearsal(outcome)).toContain(
      "Supabase migration head: none recorded",
    );
  });

  it.each([
    [["--database-url-env"]],
    [["--database-url-env", "UNSET"]],
    [["--database-url", "postgresql://postgres@127.0.0.1:5432/source"]],
  ])("refuses %j without starting anything", async (argv) => {
    await expect(
      runCli(argv, {
        env: {},
        rehearse: () => Promise.reject(new Error("started")),
      }),
    ).rejects.toThrow("--database-url-env <NAME>");
  });
});

describe("brackets that a restore rewrites", () => {
  it.each([
    ["((a AND b) AND c)", "(a AND b AND c)"],
    ["(a AND (b AND c))", "(a AND b AND c)"],
    ["(((a AND b) AND c) AND d)", "(a AND b AND c AND d)"],
    ["(a OR (b OR (c OR d)))", "(a OR b OR c OR d)"],
    ["(x OR ((a AND b) AND c))", "(x OR (a AND b AND c))"],
  ])("reads %s as %s", (expression, flat) => {
    expect(flattenBracketedRuns(expression)).toBe(flat);
  });

  it.each([
    "((tenant = 1) AND (y OR z))",
    "(((tenant = 1) AND y) OR z)",
    "((NOT (a AND b)) AND c)",
    "(NOT (a AND b) AND c)",
    "((a AND b) IS NOT TRUE AND c)",
    "(f((a AND b), c) AND d)",
    "((price * (1 + rate)) > 0)",
    "CHECK ((code ~ '^(dp|du)_[a-z]+$'::text))",
    "(a = 'x AND (y AND z)'::text)",
    "(a = 'it''s (b OR (c OR d))'::text)",
    '(a AND "b AND (c AND d)")',
  ])("leaves %s as it is", (expression) => {
    expect(flattenBracketedRuns(expression)).toBe(expression);
  });
});
