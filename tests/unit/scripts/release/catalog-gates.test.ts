import { describe, expect, it } from "vitest";

import {
  INVALID_INDEX_PROBE,
  INVALID_INDEX_SQL,
} from "../../../../scripts/lib/invalid-indexes.mjs";
import {
  NAME_COLLISION_SQL,
  runCatalogGates,
  runInvalidIndexGate,
} from "../../../../scripts/release/catalog-gates.mjs";
import { EXCLUDED_SCHEMA_PATTERN } from "../../../../scripts/release/schema-fingerprint.mjs";

const rlsPass = () => ({
  ok: true,
  failures: [],
  counts: {
    tenant: 1,
    bySchema: { public: 1, authz: 0, private: 0, platform: 0 },
    withPolicy: 1,
    listed: 0,
    stale: 0,
    definers: 0,
    tenantPolicies: 1,
    policyExceptions: 0,
    anonAllowed: 0,
    humanEntryPoints: 0,
    platformCommands: 0,
    wrappers: 0,
    sameTenantKeys: undefined,
    definerCallerChecks: undefined,
    storagePolicies: undefined,
    directReads: undefined,
  },
});

const collisionPass = () => ({ ok: true, unexpected: [], stale: [] });

describe("the invalid-index gate", () => {
  it("asks for every index PostgreSQL marks invalid in the schemas the migrations own, leaving out the platform's as the name-collision gate does", () => {
    for (const sql of [
      INVALID_INDEX_SQL,
      INVALID_INDEX_PROBE,
      NAME_COLLISION_SQL,
    ]) {
      expect(sql).toContain(`nspname !~ '${EXCLUDED_SCHEMA_PATTERN}'`);
    }

    for (const sql of [INVALID_INDEX_SQL, INVALID_INDEX_PROBE]) {
      expect(sql).toMatch(/\bpg_catalog\.pg_index\b/);
      expect(sql).toMatch(/\bNOT\s+i\.indisvalid\b/);
    }

    expect(INVALID_INDEX_PROBE).toMatch(/RAISE EXCEPTION/);
  });

  it("passes when the query names no index", () => {
    const calls: string[] = [];

    const result = runInvalidIndexGate({
      databaseUrl: "postgresql://postgres@127.0.0.1:5432/x",
      query: ({ sql }: { sql: string }) => {
        calls.push(sql);

        return [];
      },
    });

    expect(calls).toEqual([INVALID_INDEX_SQL]);
    expect(result).toEqual({ ok: true, invalid: [] });
  });

  it("fails the catalog gates and names each invalid index and the repair", () => {
    const result = runCatalogGates({
      databaseUrl: "postgresql://postgres@127.0.0.1:5432/x",
      rlsGate: rlsPass,
      collisionGate: collisionPass,
      indexGate: () => ({
        ok: false,
        invalid: ["public.donors_city_idx", "public.posted_gifts_memo_idx"],
      }),
    });

    expect(result.ok).toBe(false);
    expect(result.report).toContain("PASS: tenant RLS catalog gate");
    expect(result.report).toContain("public 1, authz 0, private 0, platform 0");
    expect(result.report).toContain("PASS: name-collision gate");
    expect(result.report).toContain(
      "FAIL: invalid-index gate: 2 invalid indexes",
    );
    expect(result.report).toContain("- public.donors_city_idx");
    expect(result.report).toContain("- public.posted_gifts_memo_idx");
    expect(result.report).toContain("DROP INDEX CONCURRENTLY");
  });

  it("passes the catalog gates when every gate passes, and says the index gate ran", () => {
    const result = runCatalogGates({
      databaseUrl: "postgresql://postgres@127.0.0.1:5432/x",
      rlsGate: rlsPass,
      collisionGate: collisionPass,
      indexGate: () => ({ ok: true, invalid: [] }),
    });

    expect(result.ok).toBe(true);
    expect(result.report).toContain(
      "PASS: invalid-index gate (no index is invalid)",
    );
  });
});
