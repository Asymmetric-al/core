import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendEmailMock } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(),
}));

vi.mock("@asym/email", () => ({ sendEmail: sendEmailMock }));

vi.mock("@asym/lib/audit/logger", () => ({
  logSystemAuditEvent: vi.fn().mockResolvedValue(undefined),
}));

import {
  DONATION_ID,
  TENANT_ID,
  freshState,
  stub,
} from "./contribution-receipt-stub";
import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import {
  applyContributionCorrection,
  loadContributionDetailFromSupabase,
} from "../../../../../packages/api/src/admin/contribution-operations/operations";

beforeEach(() => {
  sendEmailMock.mockReset();
});

describe("AL-2681 WP8b-3 P8a: sequential corrections never claim snapshots or mail legacy receipts", () => {
  it("applies sequential amount corrections and same-key replays with WP8c boundary outcome, zero snapshots, zero RPC claims, and zero mail", async () => {
    const state = freshState(true);
    const trackedClient = stub(state);
    const rpcSpy = vi.spyOn(trackedClient, "rpc");

    const { revision: rev0 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    const first = await applyContributionCorrection({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 20_000,
        receiptDelivery: { choice: "email" },
      },
      reason: "first correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev0,
      idempotencyKey: "key-p8a-s1",
    });

    const { revision: rev1 } = await loadContributionDetailFromSupabase({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(rev1).not.toBe(rev0);

    const second = await applyContributionCorrection({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 18_000,
        receiptDelivery: { choice: "pdf" },
      },
      reason: "second correction",
      actorProfileId: "profile-2",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      expectedRevision: rev1,
      idempotencyKey: "key-p8a-s2",
    });

    const afterSecond = await loadContributionDetailFromSupabase({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(afterSecond.effective.amountCents).toBe(18_000);

    const replayFirst = await applyContributionCorrection({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: {
        amount: 20_000,
        receiptDelivery: { choice: "defer", deferReason: "Hold" },
      },
      reason: "first correction",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      actorCapabilities: ["contributions.manage_receipts"],
      idempotencyKey: "key-p8a-s1",
    });

    for (const outcome of [
      first.receiptOutcome,
      second.receiptOutcome,
      replayFirst.receiptOutcome,
    ]) {
      expect(outcome).toEqual({
        status: "not_required",
        reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
        snapshotId: null,
        affectedFields: ["amount"],
        requested: null,
        confirmed: null,
      });
    }

    const afterReplay = await loadContributionDetailFromSupabase({
      supabaseAdmin: trackedClient,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(afterReplay.effective.amountCents).toBe(18_000);
    expect(replayFirst.idempotentReplay).toBe(true);
    expect(replayFirst.adjustmentId).toBe(first.adjustmentId);
    const rpcCalls = rpcSpy.mock.calls.map(([fn]) => fn);
    expect(rpcCalls).not.toContain("claim_correction_receipt_snapshot");
    expect(rpcCalls).not.toContain("check_correction_receipt_claim_current");
    expect(state.snapshots).toEqual([]);
    expect(state.emailSendLogs).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});
