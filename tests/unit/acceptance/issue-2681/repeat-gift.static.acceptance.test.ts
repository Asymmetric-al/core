import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  "supabase/migrations/20261201000200_wp8a_repeat_gift_check.sql",
  "utf-8",
);

const header = SQL.slice(0, SQL.indexOf("\nBEGIN;\n"));
const body = SQL.slice(SQL.indexOf("\nBEGIN;\n"));

const section = (name: string) => {
  const start = header.indexOf(`-- ${name}`);

  if (start === -1) {
    return "";
  }

  const next = header.slice(start + 3).search(/\n-- (Locks|Recovery|Down)\b/);

  return next < 0 ? header.slice(start) : header.slice(start, start + 3 + next);
};

describe("AL-2681 item 61 fix round: the repeat-gift migration leaves one catalog however it is applied, and carries what a release needs (R1, R5, R10)", () => {
  it("R1: the guard's two functions are revoked and granted by their owner, inside SET LOCAL ROLE tenant_guard, before RESET ROLE", () => {
    const owned = body.slice(
      body.indexOf("SET LOCAL ROLE tenant_guard;"),
      body.indexOf("RESET ROLE;"),
    );

    const grants = (text: string) =>
      text.match(/\b(?:REVOKE|GRANT)\b[^;]*;/g) ?? [];

    const after = body.slice(body.indexOf("RESET ROLE;"));

    for (const name of [
      "tenant_guard.check_signed_in_repeat_gift(",
      "tenant_guard.begin_checked_line_gift(",
    ]) {
      expect(
        grants(owned).filter((g) => g.startsWith("REVOKE ALL ON FUNCTION")),
      ).toEqual(expect.arrayContaining([expect.stringContaining(name)]));
      expect(
        grants(owned).filter((g) => g.startsWith("GRANT EXECUTE ON FUNCTION")),
      ).toEqual(expect.arrayContaining([expect.stringContaining(name)]));
      expect(grants(after).filter((g) => g.includes(name))).toEqual([]);
    }
  });

  it("R5: Locks, Recovery and a guarded Down", () => {
    expect(section("Locks")).toMatch(
      /SHARE ROW EXCLUSIVE on public\.tenants, then\s+(--\s+)?public\.donations/,
    );
    const recovery = section("Recovery");
    expect(recovery).toContain("42P07");
    expect(recovery).toContain(
      "SELECT to_regprocedure('public.begin_checked_line_gift(text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid,text)') IS NOT NULL",
    );
    const down = section("Down");

    for (const line of [
      "BEGIN;",
      "SET LOCAL lock_timeout = '5s';",
      "RAISE EXCEPTION",
      "COMMIT;",
    ]) {
      expect(down).toContain(line);
    }
  });

  it("R10: the check takes no host and declares nothing it does not use", () => {
    const fn = body.slice(
      body.indexOf("CREATE FUNCTION tenant_guard.check_signed_in_repeat_gift("),
      body.indexOf("CREATE FUNCTION tenant_guard.begin_checked_line_gift("),
    );

    expect(fn.slice(0, fn.indexOf(")\nRETURNS"))).not.toContain("p_host");
    expect(fn).not.toMatch(/v_match RECORD/);
  });

  it("R11: the repeat reader's test sets no environment stub that a failure could leave behind", () => {
    const test = readFileSync(
      "tests/unit/packages/api/workflows/money-schedule.test.ts",
      "utf-8",
    );

    expect(test).not.toContain("vi.stubEnv(");
  });

  it("last list C4: the sweep never shares rows with clear only because the sweep abandons intakes seven days old and clear reads the last 24 hours; both intervals are pinned here together", () => {
    const sweep = readFileSync(
      "supabase/migrations/20261127030200_wp8a2_rest_unpaid_and_unmatched.sql",
      "utf-8",
    );

    expect(sweep).toContain(
      "(v_intake.created_at <= v_now - interval '7 days') IS NOT TRUE",
    );

    const checked = body.slice(
      body.indexOf("CREATE FUNCTION tenant_guard.begin_checked_line_gift"),
    );

    expect(checked).toContain("d.created_at >= v_now - INTERVAL '24 hours'");
  });

  it("bot round B6: each of clear's two FOR SHARE lock queries carries the 24-hour bound itself", () => {
    const checked = body.slice(
      body.indexOf("CREATE FUNCTION tenant_guard.begin_checked_line_gift"),
    );

    const lockQuery = (alias: string) => {
      const end = checked.indexOf(`FOR SHARE OF ${alias};`);
      expect(end, alias).toBeGreaterThan(0);

      return checked.slice(checked.lastIndexOf("PERFORM 1", end), end);
    };

    for (const alias of ["o", "d"]) {
      expect(lockQuery(alias), alias).toContain(
        "AND d.created_at >= v_now - INTERVAL '24 hours'",
      );
    }
  });
});
