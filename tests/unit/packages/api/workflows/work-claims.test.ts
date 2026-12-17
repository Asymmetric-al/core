import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { TENANT_A } from "./recovery-fixtures";
import {
  acquireWorkClaim,
  releaseWorkClaim,
} from "../../../../../packages/api/src/workflows/claims";

const CLAIM_ID = "55555555-5555-4555-8555-555555555555";

describe("product work claims (#289)", () => {
  it("acquires a claim for a tenant-scoped work item", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json({
        acquired: true,
        claim_id: CLAIM_ID,
        expires_at: "2026-06-11T00:05:00.000Z",
        tenant_id: TENANT_A,
      }),
    );

    const rpc = vi.spyOn(client, "rpc");

    const result = await acquireWorkClaim(client, {
      tenantId: TENANT_A,
      subject: { type: "donation_saga_outbox", id: "outbox-1" },
      claimedBy: "dispatch-recovery-scan",
    });

    expect(result.acquired).toBe(true);
    expect(result.claimId).toBe(CLAIM_ID);
    expect(rpc).toHaveBeenCalledWith("acquire_workflow_work_claim", {
      p_tenant_id: TENANT_A,
      p_subject_type: "donation_saga_outbox",
      p_subject_id: "outbox-1",
      p_claimed_by: "dispatch-recovery-scan",
      p_ttl_seconds: 300,
    });
  });

  it("reports a duplicate attempt when an active claim already exists", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json({ acquired: false, tenant_id: TENANT_A }),
    );

    const result = await acquireWorkClaim(client, {
      tenantId: TENANT_A,
      subject: { type: "donation_saga_outbox", id: "outbox-1" },
      claimedBy: "manual-replay",
    });

    expect(result.acquired).toBe(false);
    expect(result.claimId).toBeNull();
  });

  it("releases an acquired claim", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json({ released: true, tenant_id: TENANT_A }),
    );

    const rpc = vi.spyOn(client, "rpc");

    const released = await releaseWorkClaim(client, {
      tenantId: TENANT_A,
      claimId: CLAIM_ID,
    });

    expect(released).toBe(true);
    expect(rpc).toHaveBeenCalledWith("release_workflow_work_claim", {
      p_tenant_id: TENANT_A,
      p_claim_id: CLAIM_ID,
      p_status: "released",
    });
  });
});

describe("workflow work claims migration", () => {
  const migration = readFileSync(
    new URL(
      "../../../../../supabase/migrations/20260611181000_workflow_work_claims.sql",
      import.meta.url,
    ),
    "utf-8",
  );

  it("allows only one active claim per tenant-scoped work item", () => {
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_work_claims_active[\s\S]*\(tenant_id, subject_type, subject_id\)[\s\S]*WHERE status = 'active'/,
    );
  });

  it("expires stale claims before acquiring inside the rpc", () => {
    expect(migration).toMatch(/expires_at < NOW\(\)/);
    expect(migration).toMatch(
      /ON CONFLICT \(tenant_id, subject_type, subject_id\) WHERE status = 'active' DO NOTHING/,
    );
  });

  it("restricts claim rpc execution to the service role", () => {
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.acquire_workflow_work_claim[\s\S]*FROM PUBLIC/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.acquire_workflow_work_claim[\s\S]*TO service_role/,
    );
  });
});
