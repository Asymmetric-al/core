import { describe, expect, it } from "vitest";

import {
  buildBackupRestoreSummary,
  dumpDatabase,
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

  it("exits with a failure and lists each difference", () => {
    const lines: string[] = [];

    const code = runCli(["--database-url-env", "SOURCE"], {
      env: { SOURCE: "postgresql://postgres@127.0.0.1:5432/source" },
      log: (line: string) => {
        lines.push(line);
      },
      rehearse: () => outcome,
    });

    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("Status: FAILED");
    expect(lines.join("\n")).toContain(
      "- public.funds: 12 rows in the source, 11 in the restored copy",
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
  ])("refuses %j without starting anything", (argv) => {
    expect(() =>
      runCli(argv, {
        env: {},
        rehearse: () => {
          throw new Error("started");
        },
      }),
    ).toThrow("--database-url-env <NAME>");
  });
});
