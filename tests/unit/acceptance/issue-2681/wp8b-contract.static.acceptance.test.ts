import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const FILE = "supabase/migrations/20261201030000_wp8b_contract.sql";
const DOWN = "supabase/migrations/rollback_20261201030000_wp8b_contract.sql";
const sql = () => readFileSync(FILE, "utf-8");
const header = () => sql().slice(0, sql().indexOf("\nBEGIN;\n"));
const body = () => sql().slice(sql().indexOf("\nBEGIN;\n"));

const DROPPED_NAMES = [
  "begin_donation_saga",
  "atomic_create_donation_with_audit",
  "claim_donation_saga_event",
  "claim_due_donation_saga_events",
  "claim_donation_saga_event_with_fee_quote",
  "complete_donation_saga_event",
  "record_donation_saga_failure",
  "claim_stripe_raw_event",
  "complete_stripe_raw_event",
  "record_stripe_raw_event_failure",
  "donor_portal_lifetime",
];

describe("AL-2681 WP8b pull request 1: the contract's migration and what leaves the code", () => {
  it("the migration exists under its ruled date and carries Locks, a Recovery check and a Down that points at its rollback file (fix round R4)", () => {
    expect(existsSync(FILE)).toBe(true);
    const h = header();
    expect(h).toMatch(/-- Locks\./);
    expect(h).toMatch(/-- Recovery\./);
    expect(h).toContain(
      "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'stripe_raw_events_sealed'",
    );
    expect(h).toMatch(/-- Down, an operator's last resort/);
    expect(h).toContain("rollback_20261201030000_wp8b_contract.sql");
    const down = readFileSync(DOWN, "utf-8");

    for (const part of [
      "\nBEGIN;\n",
      "SET LOCAL lock_timeout = '5s';",
      "RAISE EXCEPTION 'wp8b_contract_down_refused'",
      "FROM private.wp8b_contract_down",
      "DROP TABLE private.wp8b_contract_down;",
      "\nCOMMIT;\n",
    ]) {
      expect(down, part).toContain(part);
    }
  });

  it("one transaction, in the brief's order: locks, count gates (55000, counts only), catch-up, the Down's record, drops, legacy refusals, keys, the narrowing, the seal", () => {
    const b = body();

    const at = (needle: string) => {
      const i = b.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);

      return i;
    };

    const order = [
      at("SET LOCAL lock_timeout = '5s';"),
      at(
        "LOCK TABLE public.donation_saga_outbox IN ACCESS EXCLUSIVE MODE NOWAIT;",
      ),
      at("DO $gates$"),
      at("-- catch-up: begin"),
      at("CREATE TABLE private.wp8b_contract_down"),
      at("DROP FUNCTION public.begin_donation_saga("),
      at("CREATE OR REPLACE FUNCTION private.donations_intake_generation()"),
      at("ADD CONSTRAINT staged_gifts_donor_id_fkey"),
      at("REVOKE SELECT ON public.donations FROM authenticated;"),
      at("CREATE TRIGGER stripe_raw_events_sealed"),
      at("\nCOMMIT;"),
    ];

    expect([...order].sort((a, c) => a - c)).toEqual(order);
    expect(b).toMatch(/ERRCODE = '55000'/);
    expect(b.match(/^BEGIN;$/gm)).toHaveLength(1);
  });

  it("addendum C1: the Up never waits for a lock while it holds one: every table at once, each NOWAIT, all given back and tried again when one is held, at most 40 times, then 55P03 having changed nothing; the tables whose rows it locks are EXCLUSIVE", () => {
    const b = body();

    const locks = [
      ...b.matchAll(/^ +LOCK TABLE (\S+) IN ([A-Z ]+) MODE NOWAIT;$/gm),
    ].map((m) => `${m[1]} ${m[2]}`);

    expect(locks).toEqual([
      "public.donation_saga_outbox ACCESS EXCLUSIVE",
      "public.donations SHARE ROW EXCLUSIVE",
      "public.staged_gifts ACCESS EXCLUSIVE",
      "public.donors ACCESS EXCLUSIVE",
      "public.account_links EXCLUSIVE",
      "public.audit_logs ROW EXCLUSIVE",
      "public.stripe_raw_events SHARE ROW EXCLUSIVE",
      "public.tenants EXCLUSIVE",
      "public.parties EXCLUSIVE",
      "public.missionaries ACCESS SHARE",
      "public.profiles ACCESS SHARE",
      "auth.users EXCLUSIVE",
    ]);
    expect(b.match(/LOCK TABLE/g)).toHaveLength(locks.length);
    const block = b.slice(b.indexOf("DO $locks$"), b.indexOf("$locks$;"));

    for (const part of [
      "EXCEPTION WHEN lock_not_available THEN",
      "IF v_try >= 40 THEN",
      "RAISE EXCEPTION 'wp8b_contract_busy'",
      "ERRCODE = '55P03'",
      "pg_catalog.pg_sleep(",
    ]) {
      expect(block, part).toContain(part);
    }

    expect(b.indexOf("$locks$;")).toBeLessThan(b.indexOf("DO $gates$"));
    expect(header()).toContain(
      "this file never waits for a lock while it holds one",
    );
    expect(header()).not.toContain("writers' order");
  });

  it("addendum C1 and C2: the Down follows the same lock rule, locks the ledger before it reads it, stops psql on any error, and deletes its version from the ledger in the same transaction", () => {
    const down = readFileSync(DOWN, "utf-8");
    expect(down.split("\n")[0]).toBe("\\set ON_ERROR_STOP on");
    const b = down.slice(down.indexOf("\nBEGIN;\n"));

    const locks = [
      ...b.matchAll(/^ +LOCK TABLE (\S+) IN ([A-Z ]+) MODE NOWAIT;$/gm),
    ].map((m) => `${m[1]} ${m[2]}`);

    expect(locks).toEqual([
      "public.donation_saga_outbox ACCESS EXCLUSIVE",
      "public.donations ACCESS EXCLUSIVE",
      "public.staged_gifts ACCESS EXCLUSIVE",
      "public.donors ACCESS EXCLUSIVE",
      "public.stripe_raw_events ACCESS EXCLUSIVE",
    ]);
    expect(b).not.toMatch(/^LOCK TABLE/m);

    const ledgerLock = b.indexOf(
      "LOCK TABLE supabase_migrations.schema_migrations IN EXCLUSIVE MODE NOWAIT",
    );

    const recordLock = b.indexOf(
      "LOCK TABLE private.wp8b_contract_down IN ACCESS EXCLUSIVE MODE NOWAIT",
    );

    expect(recordLock).toBeGreaterThan(b.indexOf("DO $locks$"));
    expect(recordLock).toBeLessThan(b.indexOf("$locks$;"));
    expect(b.indexOf("$locks$;")).toBeLessThan(
      b.indexOf("DROP TABLE private.wp8b_contract_down;"),
    );
    expect(ledgerLock).toBeGreaterThan(-1);
    expect(ledgerLock).toBeLessThan(
      b.indexOf("FROM supabase_migrations.schema_migrations WHERE version >"),
    );
    expect(b).toContain("RAISE EXCEPTION 'wp8b_contract_down_busy'");
    expect(b).toContain(
      "DELETE FROM supabase_migrations.schema_migrations WHERE version = ''20261201030000''",
    );
    expect(b.indexOf("DELETE FROM supabase_migrations")).toBeLessThan(
      b.lastIndexOf("\nCOMMIT;"),
    );
  });

  it("addendum C6 e: every count gate stands before the first write, and the gates block itself writes nothing", () => {
    const b = body();
    const gatesEnd = b.indexOf("$gates$;");
    expect(gatesEnd).toBeGreaterThan(-1);
    const afterLocks = b.slice(b.indexOf("$locks$;"));

    const firstWrite = afterLocks.search(
      /^(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE|COMMENT|WITH)\b/m,
    );

    expect(firstWrite).toBeGreaterThan(afterLocks.indexOf("$gates$;"));
    const gates = b.slice(b.indexOf("DO $gates$"), gatesEnd);
    expect(gates).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/,
    );
  });

  it("fix round R5 (ruled): the catch-up of 20261126200000 now skips a Party that already has a linked login, links confirmed logins only, never two new logins to one Party, and writes one audit row per link naming the migration", () => {
    const c = sql().slice(
      sql().indexOf("-- catch-up: begin\n"),
      sql().indexOf("-- catch-up: end"),
    );

    for (const part of [
      "u.email_confirmed_at IS NOT NULL",
      "a.party_id = k.party_id",
      "INSERT INTO public.audit_logs",
      "'account_link_catch_up'",
      "'migration', '20261201030000'",
      "ON CONFLICT DO NOTHING",
    ]) {
      expect(c, part).toContain(part);
    }
  });

  it("no product code calls a dropped function", () => {
    let hits = "";

    try {
      hits = execFileSync(
        "git",
        [
          "grep",
          "-n",
          "-w",
          "-E",
          `(${DROPPED_NAMES.join("|")})`,
          "--",
          "apps",
          "packages",
          "scripts",
          ":!*.test.*",
          ":!*.md",
        ],
        { encoding: "utf-8" },
      );
    } catch (error) {
      if (!(
        error instanceof Error &&
        "status" in error &&
        error.status === 1
      )) {
        throw error;
      }
    }

    expect(hits).toBe("");
  });

  it("STRIPE_WEBHOOK_SECRET leaves the environment schema, the readiness check, the sync script and its workflow", () => {
    for (const file of [
      "packages/env/src/schema.ts",
      "scripts/verify/vercel-production-readiness.mjs",
      "scripts/sync-vercel-production-env.mjs",
      ".github/workflows/sync-vercel-production-env.yml",
    ]) {
      expect(readFileSync(file, "utf-8"), file).not.toContain(
        "STRIPE_WEBHOOK_SECRET",
      );
    }
  });

  it("donationsCollection is gone from the database package", () => {
    for (const file of [
      "packages/database/collections/index.ts",
      "packages/database/collections/registry.ts",
    ]) {
      expect(readFileSync(file, "utf-8"), file).not.toContain(
        "donationsCollection",
      );
    }
  });

  function callObjects(text: string, name: string) {
    const calls: string[] = [];
    let at = text.indexOf(name);

    while (at !== -1) {
      const open = text.indexOf("{", at);
      const close = text.indexOf(")", at);

      if (open === -1 || (close !== -1 && close < open)) {
        calls.push("");
      } else {
        let depth = 0;
        let end = open;

        for (; end < text.length; end += 1) {
          if (text[end] === "{") {
            depth += 1;
          }

          if (text[end] === "}") {
            depth -= 1;
          }

          if (depth === 0) {
            break;
          }
        }

        calls.push(text.slice(open, end + 1));
      }

      at = text.indexOf(name, at + name.length);
    }

    return calls;
  }

  const topLevelArguments = (call: string) => {
    let top = call
      .replaceAll(/\/\*[\s\S]*?\*\//g, "")
      .replaceAll(/\/\/[^\n]*/g, "")
      .trim()
      .slice(1, -1);

    for (let before = ""; before !== top;) {
      before = top;
      top = top.replaceAll(/\{[^{}]*\}|\[[^[\]]*\]|\([^()]*\)/g, "");
    }

    return top;
  };

  const namesStatus = (call: string) =>
    /(^|,)\s*p_expected_status\s*(:|,|$)/.test(topLevelArguments(call));

  it("addendum C6 d: the scan reads each call's own top-level keys: a status named only in a comment, in a neighbouring call or inside a nested argument (addendum 2 F4) does not count, and a call that names it does", () => {
    const name = "replace_staged_gift_allocations";
    const inComment = `rpc("${name}", { p_tenant_id: t, p_staged_gift_id: g, p_allocations: a /* p_expected_status */ })`;
    const lineComment = `rpc("${name}", {\n  p_tenant_id: t,\n  // p_expected_status: s,\n  p_allocations: a,\n})`;
    const neighbour = `rpc("${name}", { p_tenant_id: t, p_allocations: a }); rpc("other_function", { p_expected_status: s });`;
    const variable = `rpc("${name}", args)`;
    const nested = `rpc("${name}", { p_tenant_id: t, p_staged_gift_id: g, p_allocations: [{ fund: f, p_expected_status: s }] })`;
    const nestedObject = `rpc("${name}", { p_tenant_id: t, p_allocations: { p_expected_status: s } })`;
    const good = `rpc("${name}", {\n  p_tenant_id: t,\n  p_staged_gift_id: g,\n  p_expected_status: s,\n  p_allocations: a,\n})`;

    for (const bad of [
      inComment,
      lineComment,
      neighbour,
      variable,
      nested,
      nestedObject,
    ]) {
      const calls = callObjects(bad, name);
      expect(calls, bad).toHaveLength(1);
      const [call] = calls;

      if (call === undefined) {
        throw new TypeError("Expected one allocation call");
      }

      expect(namesStatus(call), bad).toBe(false);
    }

    expect(callObjects(good, name).map(namesStatus)).toEqual([true]);
  });

  it("WP8b review now uses the caller’s revision-checked command; any direct allocation replacement must still supply the checked status", () => {
    let files = "";

    try {
      files = execFileSync(
        "git",
        [
          "grep",
          "-l",
          "replace_staged_gift_allocations",
          "--",
          "apps",
          "packages",
          "scripts",
          ":!*.test.*",
          ":!*.md",
        ],
        { encoding: "utf-8" },
      );
    } catch (error) {
      if (!(
        error instanceof Error &&
        "status" in error &&
        error.status === 1
      )) {
        throw error;
      }
    }

    const found = files
      .split("\n")
      .filter(
        (file) =>
          Boolean(file) &&
          file !== "packages/database/types/supabase.generated.ts",
      );

    const postingCommands = readFileSync(
      "packages/api/src/admin/contributions/posting-commands.ts",
      "utf-8",
    );

    const reviewCalls = [
      ...postingCommands.matchAll(
        /\bsessionClient\.rpc\(\s*["']review_staged_gift_allocations["']/g,
      ),
    ];

    expect(reviewCalls.length).toBeGreaterThan(0);

    for (const match of reviewCalls) {
      const [args] = callObjects(
        postingCommands.slice(match.index),
        "review_staged_gift_allocations",
      );

      expect(topLevelArguments(args ?? "")).toMatch(
        /(?:^|,)\s*p_expected_updated_at\s*:\s*parsed\.data\.expectedUpdatedAt\s*(?:,|$)/,
      );
    }

    for (const file of found) {
      const calls = callObjects(
        readFileSync(file, "utf-8"),
        "replace_staged_gift_allocations",
      );

      calls.forEach((call, index) =>
        expect(namesStatus(call), `${file} call ${index + 1}`).toBe(true),
      );
    }
  });
});
