import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const M = "supabase/migrations/";
const COMPARISON = readFileSync(
  `${M}20261130020000_wp8c1_payment_comparison_and_drift.sql`,
  "utf8",
);
const DECLINE = readFileSync(
  `${M}20261130020100_wp8c1_fourth_decline.sql`,
  "utf8",
);

const header = (sql: string) => sql.slice(0, sql.indexOf("\nBEGIN;\n"));
const body = (sql: string) => sql.slice(sql.indexOf("\nBEGIN;\n"));
const section = (sql: string, name: string) => {
  const text = header(sql);
  const start = text.indexOf(`-- ${name}`);
  if (start < 0) return "";
  const next = text.slice(start + 3).search(/\n-- (Locks|Recovery|Down)\b/);
  return next < 0 ? text.slice(start) : text.slice(start, start + 3 + next);
};
const statements = (sql: string) =>
  body(sql)
    .split("\n")
    .filter((line) => /^(LOCK|ALTER TABLE|CREATE|INSERT|GRANT)\b/.test(line));

describe("AL-2681 WP8c fix round R2: both migrations carry what a release needs when it stops", () => {
  it("20261130020000 takes ACCESS EXCLUSIVE on payment_provider_accounts, then payment_event_cases, once, before any other statement, and says so", () => {
    const locks = section(COMPARISON, "Locks");
    expect(locks).toMatch(
      /ACCESS EXCLUSIVE on public\.payment_provider_accounts,\s+then\s+(--\s+)?public\.payment_event_cases/,
    );
    expect(statements(COMPARISON).slice(0, 2)).toEqual([
      "LOCK TABLE public.payment_provider_accounts IN ACCESS EXCLUSIVE MODE;",
      "LOCK TABLE public.payment_event_cases IN ACCESS EXCLUSIVE MODE;",
    ]);
    expect(COMPARISON).not.toMatch(/SHARE ROW EXCLUSIVE/);
  });

  it("20261130020000's Recovery names what a second run meets and a read-only committed check", () => {
    const recovery = section(COMPARISON, "Recovery");
    expect(recovery).toContain("42701");
    expect(recovery).toContain(
      "SELECT to_regprocedure('public.compare_provider_payments(uuid, jsonb)') IS NOT NULL",
    );
    expect(recovery).toContain("If the migration committed but its");
  });

  it("20261130020000's Down runs in its own transaction with a lock timeout, refuses while reconciliation evidence exists, and replaces the guard's function as its owner", () => {
    const down = section(COMPARISON, "Down");
    for (const line of [
      "BEGIN;",
      "SET LOCAL lock_timeout = '5s';",
      "LOCK TABLE public.payment_provider_accounts IN ACCESS EXCLUSIVE MODE;",
      "LOCK TABLE public.payment_event_cases IN ACCESS EXCLUSIVE MODE;",
      "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard; SET LOCAL ROLE tenant_guard;",
      "RESET ROLE; REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
      "COMMIT;",
    ])
      expect(down).toContain(line);
    expect(down).toMatch(
      /provenance = 'reconciliation'[\s\S]*RAISE EXCEPTION 'reconciliation_cases_exist'/,
    );
    expect(down).not.toMatch(/\(only with no reconciliation row\)/);
  });

  it("addendum A9: 20261130020000 says the full Down is for before any reconciliation case exists, how to roll back after, and how long its locks are held", () => {
    const head = header(COMPARISON);
    expect(head).toMatch(/before any reconciliation case exists/);
    expect(head).toMatch(/stop the writer/i);
    expect(head).toMatch(/keep(ing)? the wider schema and the cases/);
    expect(section(COMPARISON, "Locks")).toMatch(
      /constraint validation and the index build[\s\S]*row counts/,
    );
  });

  it("20261130020100 says it locks no table, reruns cleanly, gives a committed check that never errors, and a Down in its own transaction", () => {
    expect(section(DECLINE, "Locks")).toMatch(/no table/);
    const recovery = section(DECLINE, "Recovery");
    expect(recovery).toMatch(/reruns cleanly/);
    expect(recovery).toContain(
      "SELECT COALESCE(pg_catalog.strpos(pg_catalog.pg_get_functiondef(to_regprocedure('tenant_guard.money_apply_payment_event(uuid)')), 'fourth_decline') > 0",
    );
    expect(recovery).toContain(
      "AND pg_catalog.strpos(pg_catalog.pg_get_functiondef(to_regprocedure('tenant_guard.begin_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid)')), 'unconfirmed') > 0, false)",
    );
    const down = section(DECLINE, "Down");
    for (const line of ["BEGIN;", "SET LOCAL lock_timeout = '5s';", "COMMIT;"])
      expect(down).toContain(line);
  });
});
