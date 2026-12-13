import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendEmailMock } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(),
}));

vi.mock("@asym/email", () => ({ sendEmail: sendEmailMock }));

vi.mock("@asym/lib/audit/logger", () => ({
  logSystemAuditEvent: vi.fn().mockResolvedValue(undefined),
}));

import {
  correct,
  DONATION_ID,
  freshState,
  FUND_OTHER,
  FUND_W,
  fundRow,
  OTHER_WORKER,
  stub,
  TENANT_ID,
  W,
  workerNameLookups,
} from "./contribution-receipt-stub";
import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import {
  applyContributionCorrection,
  loadContributionDetailFromSupabase,
} from "../../../../../packages/api/src/admin/contribution-operations/operations";

import type { State } from "./contribution-receipt-stub";

beforeEach(() => {
  sendEmailMock.mockReset();
});

async function correctFund(
  state: State,
  fundId: string,
  idempotencyKey?: string,
) {
  return await applyContributionCorrection({
    supabaseAdmin: stub(state),
    tenantId: TENANT_ID,
    contributionId: DONATION_ID,
    actionType: "fund_correction",
    payload: { fundId, receiptDelivery: { choice: "pdf" } },
    reason: "the gift went to the wrong fund",
    actorProfileId: "profile-1",
    sourceSurface: "contribution_hub",
    actorCapabilities: ["contributions.manage_receipts"],
    idempotencyKey,
  });
}

function fundState(extra: Partial<State> = {}): State {
  return {
    ...freshState(false),
    donationMissionaryId: null,
    funds: [
      fundRow(FUND_W, TENANT_ID, W),
      fundRow(FUND_OTHER, "tenant-2", OTHER_WORKER),
    ],
    ops: [],
    ...extra,
  };
}

describe("contribution detail labels and retired snapshot guards", () => {
  it("Mission Control's staff detail still labels each line by the worker's profile", async () => {
    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin: stub(freshState(true)),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(
      detail.designations.lines.map((line) => line.missionaryName),
    ).toEqual(["Profile Rowan", "Profile Vale", "Profile Xu", "Profile Gone"]);
  });

  it("refuses another organization's fund or a non-UUID fund id with 400 before any write", async () => {
    for (const fundId of [FUND_OTHER, "fund-not-a-uuid"]) {
      const state = fundState();
      await expect(correctFund(state, fundId)).rejects.toMatchObject({
        status: 400,
        message: `Unknown fund for this organization: ${fundId}.`,
      });
      expect(state.adjustments).toEqual([]);
      expect(workerNameLookups(state)).toBe(0);
    }
  });

  it("a key already used on another gift is a 409 conflict and writes or sends nothing", async () => {
    const state = freshState(true);
    state.adjustments.push({
      id: "adj-other",
      tenant_id: TENANT_ID,
      donation_id: "other-gift",
      idempotency_key: "key-3",
      status: "applied",
      adjustment_type: "amount_correction",
      effective_values: { amountCents: 1000 },
      created_at: "2026-05-30T00:00:00.000Z",
    });
    await expect(correct(state, "pdf", "key-3")).rejects.toMatchObject({
      status: 409,
    });
    expect(state.adjustments).toHaveLength(1);
    expect(state.snapshots).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("a retry with the same key and the original revision returns the WP8c boundary message with zero snapshots and zero mail", async () => {
    const state = freshState(true);

    const { revision } = await loadContributionDetailFromSupabase({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    const first = await correct(state, "pdf", "key-6", revision);
    expect(first).toMatchObject({
      idempotentReplay: false,
      receiptOutcome: {
        status: "not_required",
        reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
        snapshotId: null,
      },
    });
    const retried = await correct(state, "pdf", "key-6", revision);
    expect(retried).toMatchObject({
      idempotentReplay: true,
      adjustmentId: first.adjustmentId,
      receiptOutcome: first.receiptOutcome,
    });
    expect(state.snapshots).toEqual([]);
    expect(state.emailSendLogs).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(workerNameLookups(state)).toBe(0);
  });
});
