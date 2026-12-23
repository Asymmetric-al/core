import { describe, expect, it, vi } from "vitest";

import { loadContributionDetailFromSupabase } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictReadFetch } from "./organization-funds-fixture";

const TENANT = "00000000-0000-4000-8000-000000000001";
const OTHER_TENANT = "00000000-0000-4000-8000-000000000099";
const DONATION = "00000000-0000-4000-8000-000000000002";
const STAGED = "00000000-0000-4000-8000-000000000003";
const POSTED = "00000000-0000-4000-8000-000000000004";

async function loadHistory(
  operationRows: { id: string; created_at: string }[],
  auditLogRows: { id: string; created_at: string }[],
) {
  const tables = {
    donations: [
      {
        id: DONATION,
        tenant_id: TENANT,
        amount: 5000,
        currency: "usd",
        status: "completed",
        created_at: "2026-05-01T00:00:00.000Z",
        updated_at: "2026-05-01T00:00:00.000Z",
      },
      {
        id: DONATION,
        tenant_id: OTHER_TENANT,
        amount: 9999,
        currency: "usd",
        status: "completed",
        created_at: "2026-05-01T00:00:00.000Z",
        updated_at: "2026-05-01T00:00:00.000Z",
      },
    ],
    contribution_adjustments: [],
    staged_gifts: [
      {
        id: STAGED,
        tenant_id: TENANT,
        donation_id: DONATION,
        status: "posted",
        updated_at: "2026-05-04T00:00:00.000Z",
      },
    ],
    posted_gifts: [{ id: POSTED, tenant_id: TENANT, donation_id: DONATION }],
    staged_gift_allocations: [],
    contribution_corrections: [],
    contribution_correction_requests: [],
    donation_crm_links: [],
    contribution_operation_audit_events: [
      ...operationRows.map((row) => ({
        tenant_id: TENANT,
        donation_id: DONATION,
        operation: "resend_receipt",
        source_surface: "contribution_hub",
        reason: null,
        downstream_effects: null,
        ...row,
      })),
      {
        id: "foreign-operation",
        tenant_id: OTHER_TENANT,
        donation_id: DONATION,
        operation: "resend_receipt",
        source_surface: "contribution_hub",
        reason: null,
        downstream_effects: null,
        created_at: "2026-06-01T00:00:00.000Z",
      },
    ],
    audit_logs: [
      ...auditLogRows.map((row) => ({
        tenant_id: TENANT,
        resource_id: STAGED,
        action: "staged_gift_posted",
        details: { source_surface: "contribution_hub" },
        ...row,
      })),
      {
        id: "foreign-log",
        tenant_id: OTHER_TENANT,
        resource_id: STAGED,
        action: "staged_gift_posted",
        details: { source_surface: "contribution_hub" },
        created_at: "2026-06-01T00:00:00.000Z",
      },
    ],
  };

  const read = vi.fn(strictReadFetch(tables, undefined, undefined, TENANT));
  const rejected: unknown[] = [];

  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    try {
      return await read(input, init);
    } catch (error) {
      rejected.push(error);
      throw error;
    }
  });

  const detail = await loadContributionDetailFromSupabase({
    sessionClient,
    tenantId: TENANT,
    contributionId: DONATION,
    withHolds: false,
  });

  expect(rejected).toEqual([]);

  return detail;
}

describe("merged contribution history is ordered by parsed time, newest first", () => {
  it("orders a fractional-second +00:00 event ahead of an earlier whole-second +00:00 event in the same second", async () => {
    const detail = await loadHistory(
      [{ id: "whole-second", created_at: "2026-05-01T00:00:00+00:00" }],
      [{ id: "tenth-second", created_at: "2026-05-01T00:00:00.1+00:00" }],
    );

    expect(detail.auditEvents.map((event) => event.id)).toEqual([
      "tenth-second",
      "whole-second",
    ]);
  });

  it("orders a Z timestamp against a +00:00 timestamp by instant and breaks ties deterministically", async () => {
    const detail = await loadHistory(
      [
        { id: "z-earlier", created_at: "2026-05-01T00:00:00Z" },
        { id: "tie-b", created_at: "2026-05-01T00:00:02Z" },
      ],
      [
        { id: "offset-later", created_at: "2026-05-01T00:00:00.1+00:00" },
        { id: "tie-a", created_at: "2026-05-01T00:00:02+00:00" },
      ],
    );

    expect(detail.auditEvents.map((event) => event.id)).toEqual([
      "tie-a",
      "tie-b",
      "offset-later",
      "z-earlier",
    ]);
  });

  it("keeps the newer fractional-second event and drops the older whole-second event at the cut of 50", async () => {
    const newerOps = Array.from({ length: 25 }, (_, index) => ({
      id: `op-${String(index).padStart(2, "0")}`,
      created_at: `2026-05-02T00:00:${String(index).padStart(2, "0")}.000Z`,
    }));

    const newerLogs = Array.from({ length: 24 }, (_, index) => ({
      id: `log-${String(index).padStart(2, "0")}`,
      created_at: `2026-05-02T00:01:${String(index).padStart(2, "0")}.000Z`,
    }));

    const detail = await loadHistory(
      [
        ...newerOps,
        { id: "older-whole", created_at: "2026-05-01T00:00:00+00:00" },
      ],
      [
        ...newerLogs,
        { id: "newer-tenth", created_at: "2026-05-01T00:00:00.1+00:00" },
      ],
    );

    expect(detail.auditEvents).toHaveLength(50);
    expect(detail.auditEvents.at(-1)?.id).toBe("newer-tenth");
    expect(detail.auditEvents.map((event) => event.id)).not.toContain(
      "older-whole",
    );
  });

  it("places an unparseable timestamp last without throwing", async () => {
    const detail = await loadHistory(
      [{ id: "unparseable", created_at: "not-a-timestamp" }],
      [{ id: "valid-event", created_at: "2026-05-01T00:00:00+00:00" }],
    );

    expect(detail.auditEvents.map((event) => event.id)).toEqual([
      "valid-event",
      "unparseable",
    ]);
  });
});
