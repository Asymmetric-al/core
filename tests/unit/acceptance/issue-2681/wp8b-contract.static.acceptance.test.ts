import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const FILE = "supabase/migrations/20261201030000_wp8b_contract.sql";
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
  it("the migration exists under its ruled date and carries Locks, a Recovery check and a guarded Down", () => {
    expect(existsSync(FILE)).toBe(true);
    const h = header();
    expect(h).toMatch(/-- Locks,/);
    expect(h).toMatch(/-- Recovery\./);
    expect(h).toContain(
      "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'stripe_raw_events_sealed'",
    );
    expect(h).toMatch(/-- Down, an operator's last resort/);
    for (const part of [
      "--   BEGIN;",
      "--   SET LOCAL lock_timeout = '5s';",
      "RAISE EXCEPTION 'wp8b_contract_down_refused'",
      "--   COMMIT;",
    ])
      expect(h, part).toContain(part);
  });

  it("one transaction, in the brief's order: locks, count gates (55000, counts only), catch-up, drops, legacy refusals, donor keys, the narrowing, the seal", () => {
    const b = body();
    const at = (needle: string) => {
      const i = b.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const order = [
      at("SET LOCAL lock_timeout = '5s';"),
      at("LOCK TABLE public.donations IN SHARE MODE;"),
      at("DO $gates$"),
      at("-- catch-up: begin"),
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

  it("the catch-up is the 20261126200000 SQL verbatim", () => {
    const between = (text: string) =>
      text.slice(
        text.indexOf("-- catch-up: begin\n"),
        text.indexOf("-- catch-up: end"),
      );
    const original = readFileSync(
      "supabase/migrations/20261126200000_wp5_rest_party_writer.sql",
      "utf8",
    );
    expect(between(sql())).toBe(between(original));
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
});
