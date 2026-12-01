import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const FILE = "supabase/migrations/20261201030000_wp8b_contract.sql";
const DOWN = "supabase/migrations/rollback_20261201030000_wp8b_contract.sql";
const sql = () => readFileSync(FILE, "utf8");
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
    expect(h).toMatch(/-- Locks,/);
    expect(h).toMatch(/-- Recovery\./);
    expect(h).toContain(
      "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'stripe_raw_events_sealed'",
    );
    expect(h).toMatch(/-- Down, an operator's last resort/);
    expect(h).toContain("rollback_20261201030000_wp8b_contract.sql");
    const down = readFileSync(DOWN, "utf8");
    for (const part of [
      "\nBEGIN;\n",
      "SET LOCAL lock_timeout = '5s';",
      "RAISE EXCEPTION 'wp8b_contract_down_refused'",
      "FROM private.wp8b_contract_down",
      "DROP TABLE private.wp8b_contract_down;",
      "\nCOMMIT;\n",
    ])
      expect(down, part).toContain(part);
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
      at("LOCK TABLE public.donation_saga_outbox IN ACCESS EXCLUSIVE MODE;"),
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

  it("fix round R3: every table is locked first, once, in the writers' order (the outbox before donations), in the strongest mode the file needs, and no LOCK follows the gates", () => {
    const b = body();
    const locks = [
      ...b.matchAll(/^LOCK TABLE (\S+) IN ([A-Z ]+) MODE;$/gm),
    ].map((m) => `${m[1]} ${m[2]}`);
    expect(locks).toEqual([
      "public.donation_saga_outbox ACCESS EXCLUSIVE",
      "public.donations SHARE ROW EXCLUSIVE",
      "public.staged_gifts ACCESS EXCLUSIVE",
      "public.donors ACCESS EXCLUSIVE",
      "public.account_links ROW EXCLUSIVE",
      "public.audit_logs ROW EXCLUSIVE",
      "public.stripe_raw_events SHARE ROW EXCLUSIVE",
      "public.tenants ROW SHARE",
      "public.parties ROW SHARE",
      "public.missionaries ACCESS SHARE",
      "public.profiles ACCESS SHARE",
      "auth.users ROW SHARE",
    ]);
    expect(b.lastIndexOf("\nLOCK TABLE ")).toBeLessThan(
      b.indexOf("DO $gates$"),
    );
    expect(header()).toContain(
      "public.donation_saga_outbox (ACCESS EXCLUSIVE), public.donations (SHARE ROW EXCLUSIVE)",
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
    ])
      expect(c, part).toContain(part);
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
        { encoding: "utf8" },
      );
    } catch (e) {
      if ((e as { status?: number }).status !== 1) throw e;
    }
    expect(hits).toBe("");
  });

  it("STRIPE_WEBHOOK_SECRET leaves the environment schema, the readiness check, the sync script and its workflow", () => {
    for (const file of [
      "packages/env/src/schema.ts",
      "scripts/verify/vercel-production-readiness.mjs",
      "scripts/sync-vercel-production-env.mjs",
      ".github/workflows/sync-vercel-production-env.yml",
    ])
      expect(readFileSync(file, "utf8"), file).not.toContain(
        "STRIPE_WEBHOOK_SECRET",
      );
  });

  it("donationsCollection is gone from the database package", () => {
    for (const file of [
      "packages/database/collections/tables/giving.ts",
      "packages/database/collections/client-db.ts",
      "packages/database/collections/collections.ts",
      "packages/database/collections/index.ts",
      "packages/database/collections/registry.ts",
    ])
      expect(readFileSync(file, "utf8"), file).not.toContain(
        "donationsCollection",
      );
  });
  it("fix round R9 T8: every product call of replace_staged_gift_allocations passes the checked status, so the retired three-argument shape is never called", () => {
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
        { encoding: "utf8" },
      );
    } catch (e) {
      if ((e as { status?: number }).status !== 1) throw e;
    }
    for (const file of files.split("\n").filter(Boolean)) {
      const text = readFileSync(file, "utf8");
      let at = text.indexOf("replace_staged_gift_allocations");
      while (at !== -1) {
        expect(text.slice(at, at + 600), `${file} at ${at}`).toContain(
          "p_expected_status",
        );
        at = text.indexOf("replace_staged_gift_allocations", at + 1);
      }
    }
  });
});
