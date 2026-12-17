import { readdirSync, readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";

describe("replace_staged_gift_allocations migration invariant", () => {
  it("keeps the database replacement atomic, tenant scoped and conditional on the checked status", () => {
    const directory = new URL(
      "../../../../../../supabase/migrations/",
      import.meta.url,
    );

    const [file, ...others] = readdirSync(directory).filter((name) =>
      /^\d{14}_staged_gift_allocations_expected_status\.sql$/.test(name),
    );

    assert.isDefined(file, "the expected-status migration exists");
    expect(others).toEqual([]);
    const migration = readFileSync(new URL(file, directory), "utf-8");

    expect(migration).not.toMatch(
      /DROP\s+FUNCTION[^;]*replace_staged_gift_allocations/i,
    );
    expect(migration.replaceAll(/\n--\s*/g, " ")).toMatch(
      /The three-argument function stays as 20260707220134_atomic_staged_gift_allocation_replace\.sql made it[\s\S]*It is dropped by the package that retires the legacy review route/,
    );
    expect(migration).toMatch(
      /SELECT sg\.status\s+INTO v_status\s+FROM public\.staged_gifts sg\s+WHERE sg\.id = p_staged_gift_id\s+AND sg\.tenant_id = p_tenant_id\s+FOR UPDATE;/,
    );
    expect(migration).toMatch(
      /IF v_status <> p_expected_status THEN\s+RAISE EXCEPTION 'Staged gift changed since it was checked'\s+USING ERRCODE = '40001';/,
    );
    expect(migration).toMatch(
      /DELETE FROM public\.staged_gift_allocations\s+WHERE staged_gift_id = p_staged_gift_id\s+AND tenant_id = p_tenant_id/,
    );
    expect(migration).toContain("jsonb_to_recordset(p_allocations)");
    expect(migration).toMatch(
      /REVOKE EXECUTE ON FUNCTION public\.replace_staged_gift_allocations\(UUID, UUID, JSONB, TEXT\)\s+FROM PUBLIC, anon, authenticated;/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.replace_staged_gift_allocations\(UUID, UUID, JSONB, TEXT\)\s+TO service_role;/,
    );
  });
});
