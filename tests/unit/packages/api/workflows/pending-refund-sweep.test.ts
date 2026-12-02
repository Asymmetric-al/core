import { InngestTestEngine } from "@inngest/test";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  client: { name: "workflow-client" } as Record<string, unknown>,
  clients: 0,
  scan: vi.fn(),
  list: vi.fn(),
  listClaimed: vi.fn(),
  reconcile: vi.fn(),
  reconcileClaimed: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/workflows/admin-client", () => ({
  requireWorkflowAdminClient: () => {
    state.clients += 1;
    return state.client;
  },
}));
vi.mock("../../../../../packages/api/src/workflows/recovery", () => ({
  runDispatchRecoveryScan: state.scan,
}));
vi.mock("../../../../../packages/api/src/identity/sign-in-limits", () => ({
  trimSignInWindows: async () => 0,
}));
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/store",
  () => ({
    advanceContributionRefundAttempt: async ({
      attempt,
    }: {
      attempt: unknown;
    }) => attempt,
    listAgedPendingContributionRefundAttempts: state.list,
    listAgedClaimedContributionRefundAttempts: state.listClaimed,
  }),
);
vi.mock("../../../../../packages/api/src/stripe/refunds", () => ({
  reconcileStripeRefundByProviderId: state.reconcile,
  reconcileAgedClaimedContributionRefundAttempt: state.reconcileClaimed,
}));

import { dispatchRecoveryScan } from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";

const attempt = (id: string, providerReferenceId: string | null) => ({
  id,
  tenantId: `tenant-${id}`,
  providerReferenceId,
});

async function oneTick() {
  return new InngestTestEngine({ function: dispatchRecoveryScan })
    .execute()
    .catch((error: unknown) => ({ result: undefined, error }));
}

beforeEach(() => {
  state.clients = 0;
  state.scan.mockReset().mockResolvedValue({ retried: 0 });
  state.list.mockReset().mockResolvedValue([]);
  state.listClaimed.mockReset().mockResolvedValue([]);
  state.reconcile.mockReset();
  state.reconcileClaimed.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("AL-2681 part C-2b fix round F2: aged pending refund attempts keep a scheduled reconciliation pass", () => {
  it("the half-hourly dispatch recovery tick revisits each aged pending attempt on its one client, and a failed one stays for the next pass", async () => {
    state.list.mockResolvedValue([
      attempt("a", "re_a"),
      attempt("b", null),
      attempt("c", "re_c"),
    ]);
    state.reconcile
      .mockRejectedValueOnce(new Error("Stripe read failed"))
      .mockResolvedValueOnce({ action: "refund_succeeded", handled: true });

    const { result } = (await oneTick()) as { result: unknown };

    expect(state.clients).toBe(1);
    expect(state.list).toHaveBeenCalledWith({ supabaseAdmin: state.client });
    expect(state.reconcile.mock.calls).toEqual([
      [
        {
          supabaseAdmin: state.client,
          tenantId: "tenant-a",
          providerRefundId: "re_a",
        },
      ],
      [
        {
          supabaseAdmin: state.client,
          tenantId: "tenant-c",
          providerRefundId: "re_c",
        },
      ],
    ]);
    expect(result).toMatchObject({
      retried: 0,
      refunds: {
        scanned: 3,
        outcomes: [
          {
            action: "refund_reconciliation_failed",
            providerRefundId: "re_a",
          },
          { action: "refund_succeeded" },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toContain("Stripe read failed");
  });

  it("a dispatch scan that throws still lets the refund pass run, and still fails the tick", async () => {
    state.scan.mockRejectedValue(new Error("ledger read failed"));
    state.list.mockResolvedValue([attempt("a", "re_a")]);
    state.reconcile.mockResolvedValue({ action: "refund_succeeded" });

    const { error } = (await oneTick()) as { error?: unknown };

    expect(state.reconcile).toHaveBeenCalledTimes(1);
    expect(String((error as Error | undefined)?.message ?? error)).toContain(
      "ledger read failed",
    );
  });

  it("F5: a failed pending scan still processes claimed attempts", async () => {
    state.list.mockRejectedValue(new Error("refund attempts unavailable"));
    state.listClaimed.mockResolvedValue([attempt("claimed", null)]);
    state.reconcileClaimed.mockResolvedValue({ action: "refund_pending" });

    const { result } = (await oneTick()) as { result: unknown };

    expect(state.scan).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      retried: 0,
      refunds: { scanned: 1, outcomes: [{ action: "refund_pending" }] },
    });
  });

  it("the dispatch recovery scan still takes exactly one workflow admin client", () => {
    const source = readFileSync(
      new URL(
        "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source.match(/requireWorkflowAdminClient\(/g)).toHaveLength(1);
  });

  it("K2: sweeps aged stranded claimed refund attempts and reconciles them against provider truth", async () => {
    const stranded = {
      id: "claimed-1",
      tenantId: "tenant-claimed",
      donationId: "don-claimed",
      idempotencyKey: "key-claimed-1",
      requestedAmount: 5000,
      state: "claimed",
      providerOutcome: null,
      providerReferenceId: null,
      correctionId: null,
      claimedAt: "2026-12-01T00:00:00.000Z",
      finalizedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    state.listClaimed.mockResolvedValue([stranded]);
    state.reconcileClaimed.mockResolvedValue({
      action: "refund_claim_expired_uncreated",
      donationId: "don-claimed",
      handled: true,
    });

    const { result } = (await oneTick()) as { result: unknown };

    expect(state.listClaimed).toHaveBeenCalledWith({
      supabaseAdmin: state.client,
    });
    expect(state.reconcileClaimed).toHaveBeenCalledWith({
      supabaseAdmin: state.client,
      attempt: stranded,
    });
    expect(result).toMatchObject({
      refunds: {
        scanned: 1,
        outcomes: [
          {
            action: "refund_claim_expired_uncreated",
            donationId: "don-claimed",
          },
        ],
      },
    });
  });
});
