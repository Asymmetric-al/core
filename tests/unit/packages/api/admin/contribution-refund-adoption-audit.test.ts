import { describe, expect, it } from "vitest";

import { adoptLegacyRefundForReview } from "../../../../../packages/api/src/admin/contribution-operations/store";

type Row = Record<string, unknown>;
type Call = { table: string; op: string; values: Row | null; filters: Row };

function fakeAdmin(answers: {
  adopted: Row | null;
  auditError?: { message: string };
}) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      const call: Call = { table, op: "", values: null, filters: {} };
      calls.push(call);
      const chain: Row = {
        update(values: Row) {
          call.op = "update";
          call.values = values;
          return chain;
        },
        insert(values: Row) {
          call.op = "insert";
          call.values = values;
          return chain;
        },
        eq(column: string, value: unknown) {
          call.filters[column] = value;
          return chain;
        },
        in(column: string, value: unknown) {
          call.filters[column] = value;
          return chain;
        },
        is(column: string, value: unknown) {
          call.filters[column] = value;
          return chain;
        },
        select: () => chain,
        maybeSingle: async () => ({
          data:
            call.op === "update" && table === "contribution_refund_attempts"
              ? call.filters.updated_at === "2026-12-01T00:00:00.000Z"
                ? answers.adopted
                : { id: "attempt-1" }
              : null,
          error: null,
        }),
        single: async () =>
          answers.auditError
            ? { data: null, error: answers.auditError }
            : { data: { id: "audit-1" }, error: null },
      };
      return chain;
    },
  };
  return { client: client as never, calls };
}

const attempt = {
  id: "attempt-1",
  tenantId: "tenant-1",
  donationId: "donation-1",
  state: "finalized",
  recoveryContext: { legacy: true },
  updatedAt: "2026-12-01T00:00:00.000Z",
} as never;

describe("adopting a finalized legacy refund for staff review (AL-2681 WP8c-2 Piece 7b)", () => {
  it("writes one automation audit event for the gift with the attempt it adopted", async () => {
    const { client, calls } = fakeAdmin({
      adopted: { id: "attempt-1", updated_at: "2026-12-07T00:00:00.000Z" },
    });
    await expect(
      adoptLegacyRefundForReview({ supabaseAdmin: client, attempt }),
    ).resolves.toBe(true);
    const audits = calls.filter(
      (c) => c.table === "contribution_operation_audit_events",
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.values).toMatchObject({
      tenant_id: "tenant-1",
      donation_id: "donation-1",
      resource_id: "donation-1",
      operation: "refund",
      source_surface: "automation",
      actor_profile_id: null,
      reason: expect.stringContaining("Do not resend"),
      downstream_effects: { refundAttemptId: "attempt-1", needsPerson: true },
    });
  });

  it("writes no audit event when another holder changed the attempt first", async () => {
    const { client, calls } = fakeAdmin({ adopted: null });
    await expect(
      adoptLegacyRefundForReview({ supabaseAdmin: client, attempt }),
    ).resolves.toBe(false);
    expect(
      calls.some((c) => c.table === "contribution_operation_audit_events"),
    ).toBe(false);
  });

  it("puts the attempt back for the next sweep when its audit event cannot be written", async () => {
    const { client, calls } = fakeAdmin({
      adopted: { id: "attempt-1", updated_at: "2026-12-07T00:00:00.000Z" },
      auditError: { message: "audit unavailable" },
    });
    await expect(
      adoptLegacyRefundForReview({ supabaseAdmin: client, attempt }),
    ).rejects.toThrow();
    const updates = calls.filter(
      (c) => c.table === "contribution_refund_attempts" && c.op === "update",
    );
    expect(updates).toHaveLength(2);
    expect(updates[1]!.values).toMatchObject({
      recovery_context: { legacy: true },
    });
    expect(updates[1]!.filters).toMatchObject({
      tenant_id: "tenant-1",
      id: "attempt-1",
      updated_at: "2026-12-07T00:00:00.000Z",
    });
  });
});
