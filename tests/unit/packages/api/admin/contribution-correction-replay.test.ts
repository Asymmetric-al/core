import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendEmailMock } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(),
}));

vi.mock("@asym/email", () => ({ sendEmail: sendEmailMock }));

vi.mock("@asym/lib/audit/logger", () => ({
  logSystemAuditEvent: vi.fn().mockResolvedValue(undefined),
}));

import { executeContributionActionFromBag as executeContributionAction } from "./contribution-operations-test-helpers";
import {
  DONATION_ID,
  freshState,
  stub,
  TENANT_ID,
} from "./contribution-receipt-stub";
import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import {
  applyContributionCorrection,
  loadContributionDetailFromSupabase,
} from "../../../../../packages/api/src/admin/contribution-operations/operations";

import type { State } from "./contribution-receipt-stub";
import type { ContributionActionType } from "../../../../../packages/api/src/admin/contribution-operations/types";

const DIFFERENT = /already used for a different correction/;

const BOUNDARY_OUTCOME = {
  status: "not_required" as const,
  reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
  snapshotId: null,
  affectedFields: ["amount"],
  requested: null,
  confirmed: null,
};

async function correctWith(
  state: State,
  options: {
    key: string;
    amount?: number;
    actionType?: ContributionActionType;
    choice?: "email" | "pdf" | "defer" | "none";
    expectedRevision?: string;
    capabilities?: string[];
  },
) {
  const choice = options.choice ?? "email";
  const actionType = options.actionType ?? "amount_correction";

  return await applyContributionCorrection({
    supabaseAdmin: stub(state),
    tenantId: TENANT_ID,
    contributionId: DONATION_ID,
    actionType,
    payload: {
      ...(actionType === "amount_correction"
        ? { amount: options.amount ?? 20_000 }
        : { fundId: null }),
      ...(choice === "none"
        ? {}
        : {
            receiptDelivery:
              choice === "defer"
                ? { choice, deferReason: "The donor asked to wait" }
                : { choice },
          }),
    },
    reason: "data entry error",
    actorProfileId: "profile-1",
    sourceSurface: "contribution_hub",
    actorCapabilities: options.capabilities ?? [
      "contributions.manage_receipts",
    ],
    idempotencyKey: options.key,
    expectedRevision: options.expectedRevision,
  });
}

const committed = (
  key: string,
  values: Record<string, unknown>,
  type = "amount_correction",
) => ({
  id: "adj-1",
  tenant_id: TENANT_ID,
  donation_id: DONATION_ID,
  idempotency_key: key,
  receipt_decision: "follow_up",
  status: "applied",
  adjustment_type: type,
  effective_values: values,
  created_at: "2026-06-01T00:00:00.000Z",
});

beforeEach(() => {
  sendEmailMock.mockReset();
});

describe("AL-2681 issue 2857 item 30: a key already used for a different correction is refused", () => {
  it("the same key with another amount after commit: 409, and nothing is written or sent", async () => {
    const state = freshState(true);
    const first = await correctWith(state, { key: "key-30" });
    expect(first).toMatchObject({
      idempotentReplay: false,
      receiptOutcome: BOUNDARY_OUTCOME,
    });
    expect(sendEmailMock).not.toHaveBeenCalled();
    await expect(
      correctWith(state, { key: "key-30", amount: 21_000 }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(DIFFERENT),
    });
    expect(state.adjustments).toHaveLength(1);
    expect(state.snapshots).toEqual([]);
    expect(state.emailSendLogs).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("the same key with the same values replays the first correction with the same WP8c boundary answer", async () => {
    const state = freshState(true);
    await correctWith(state, { key: "key-30-same" });
    const replay = await correctWith(state, { key: "key-30-same" });
    expect(replay).toMatchObject({
      idempotentReplay: true,
      adjustmentId: "adj-1",
      receiptOutcome: BOUNDARY_OUTCOME,
    });
    expect(state.adjustments).toHaveLength(1);
    expect(state.snapshots).toEqual([]);
    expect(state.emailSendLogs).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("an older historical correction without receipt_decision replays with the WP8c boundary answer and zero snapshots or mail", async () => {
    const state = freshState(true);
    state.adjustments.push({
      ...committed("historical", { amountCents: 20_000 }),
      receipt_decision: null,
    });

    const result = await correctWith(state, {
      key: "historical",
      choice: "email",
    });

    expect(result.receiptOutcome).toEqual(BOUNDARY_OUTCOME);
    expect(state.snapshots).toHaveLength(0);
    expect(state.emailSendLogs).toHaveLength(0);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("the same key as a stored correction of another action type of this gift: 409, and nothing is written or sent", async () => {
    const state = freshState(true);
    state.adjustments.push(
      committed("key-30-type", { fundId: null }, "fund_correction"),
    );
    await expect(
      correctWith(state, { key: "key-30-type" }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(DIFFERENT),
    });
    expect(state.adjustments).toHaveLength(1);
    expect(state.snapshots).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("on the raced path, a winner that committed another amount under the key: 409, and nothing is written or sent", async () => {
    const state: State = {
      ...freshState(true),
      winnerRow: committed("key-30-race", { amountCents: 21_000 }),
    };

    await expect(
      correctWith(state, { key: "key-30-race" }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(DIFFERENT),
    });
    expect(state.adjustments).toHaveLength(1);
    expect(state.snapshots).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe("AL-2681 issue 2857 item 32: a retry whose key commits between the key lookup and the revision check is replayed, not refused", () => {
  it("the key's first attempt commits after the lookup missed it: the retry, with the revision its first attempt was given, replays that correction", async () => {
    const state = freshState(true);

    const { revision } = await loadContributionDetailFromSupabase({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    state.commitOnFirstKeyLookup = committed("key-32", { amountCents: 20_000 });

    const replay = await correctWith(state, {
      key: "key-32",
      choice: "pdf",
      expectedRevision: revision,
    });

    expect(replay).toMatchObject({
      idempotentReplay: true,
      adjustmentId: "adj-1",
      receiptOutcome: BOUNDARY_OUTCOME,
    });
    expect(state.adjustments).toHaveLength(1);
    expect(state.snapshots).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("a key that appears during detail loading replays its stored decision without a client revision", async () => {
    const state = freshState(true);
    state.stagedGift!.receipt_status = "pending";
    state.commitOnFirstKeyLookup = {
      ...committed("race-decision", { amountCents: 20_000 }),
      receipt_decision: "not_due",
      receipt_action: null,
    };

    const replay = await correctWith(state, {
      key: "race-decision",
      choice: "none",
    });

    expect(replay).toMatchObject({
      status: "applied",
      idempotentReplay: true,
      receiptOutcome: null,
      adjustmentId: "adj-1",
    });
    expect(state.snapshots).toHaveLength(0);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("the same race with other values under the key: 409 for a different correction, and nothing is written or sent", async () => {
    const state = freshState(true);

    const { revision } = await loadContributionDetailFromSupabase({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    state.commitOnFirstKeyLookup = committed("key-32-other", {
      amountCents: 21_000,
    });
    await expect(
      correctWith(state, { key: "key-32-other", expectedRevision: revision }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(DIFFERENT),
    });
    expect(state.adjustments).toHaveLength(1);
    expect(state.snapshots).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("guard: with no key, a moved revision is still 409 for a changed gift", async () => {
    const state = freshState(true);
    await expect(
      applyContributionCorrection({
        supabaseAdmin: stub(state),
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        actionType: "amount_correction",
        payload: { amount: 20_000, receiptDelivery: { choice: "pdf" } },
        reason: "data entry error",
        actorProfileId: "profile-1",
        sourceSurface: "contribution_hub",
        actorCapabilities: ["contributions.manage_receipts"],
        expectedRevision: "a-revision-that-moved",
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/changed since you loaded it/),
    });
    expect(state.adjustments).toEqual([]);
  });
});

describe("AL-2681 issue 2857 item 31: the direct correction's replay answer carries the receipt's state", () => {
  it("a replayed correction answers the receipt outcome its replay reported", async () => {
    const receiptOutcome = { ...BOUNDARY_OUTCOME };

    const applyCorrection = vi.fn().mockResolvedValue({
      before: { amount: 1000 },
      after: { amount: 1200 },
      status: "applied",
      adjustmentId: "adj-1",
      idempotentReplay: true,
      receiptOutcome,
    });

    const result = await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      sourceSurface: "contribution_hub",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Corrected imported check amount",
      confirmationToken: "confirm",
      payload: { amount: 1200 },
      approvalPolicy: resolveCorrectionApprovalPolicy({
        ownership_mode: "no_approval_required",
        suppressed_gates: [],
        stronger_approval_categories: [],
      }),
      dependencies: {
        applyCorrection,
        createCorrectionRecord: vi.fn().mockResolvedValue("correction_1"),
        appendAuditEvent: vi.fn().mockResolvedValue("audit_1"),
        loadContributionDetail: vi.fn().mockResolvedValue({ id: "donation_1" }),
      },
    });

    expect(result).toMatchObject({
      idempotentReplay: true,
      adjustmentId: "adj-1",
      receiptOutcome,
    });
  });
});

describe("AL-2681 PR 2b A fix round, F3 and F5: replay reloads corrected detail and returns identical WP8c boundary answer for any choice", () => {
  it("the key's correction commits on the second lookup after an unrelated change moved the revision: the answer carries the corrected amount with zero snapshots or mail", async () => {
    const state = freshState(true);

    const { revision } = await loadContributionDetailFromSupabase({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    state.stagedGift.review_reason = "an unrelated change";
    state.commitOnSecondKeyLookup = committed("key-f3", {
      amountCents: 20_000,
    });

    const replay = await correctWith(state, {
      key: "key-f3",
      expectedRevision: revision,
    });

    expect(replay.idempotentReplay).toBe(true);
    expect(JSON.stringify(replay.after)).toContain("20000");
    expect(replay.receiptOutcome).toEqual(BOUNDARY_OUTCOME);
    expect(state.snapshots).toEqual([]);
    expect(state.emailSendLogs).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("replaying with email, pdf, defer, or no choice returns the exact same WP8c boundary answer with zero snapshots and zero mail", async () => {
    const state = freshState(true);
    const first = await correctWith(state, { key: "key-f5", choice: "email" });
    expect(first.receiptOutcome).toEqual(BOUNDARY_OUTCOME);

    for (const choice of ["email", "pdf", "defer", "none"] as const) {
      const replay = await correctWith(state, { key: "key-f5", choice });
      expect(replay.idempotentReplay, choice).toBe(true);
      expect(replay.adjustmentId, choice).toBe(first.adjustmentId);
      expect(replay.receiptOutcome, choice).toEqual(BOUNDARY_OUTCOME);
    }

    expect(state.snapshots).toEqual([]);
    expect(state.emailSendLogs).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe("AL-2681 PR 2b A fix round: the replay's audit event records what it reported", () => {
  it("a replayed correction's audit event carries the receipt outcome and null snapshot id", async () => {
    const receiptOutcome = { ...BOUNDARY_OUTCOME };
    const appendAuditEvent = vi.fn().mockResolvedValue("audit_1");
    await executeContributionAction({
      tenantId: "tenant_1",
      actorProfileId: "profile_1",
      actorPermissions: ["finance:manage_contributions"],
      sourceSurface: "contribution_hub",
      contributionId: "donation_1",
      actionType: "amount_correction",
      reason: "Corrected imported check amount",
      confirmationToken: "confirm",
      payload: { amount: 1200 },
      approvalPolicy: resolveCorrectionApprovalPolicy({
        ownership_mode: "no_approval_required",
        suppressed_gates: [],
        stronger_approval_categories: [],
      }),
      dependencies: {
        applyCorrection: vi.fn().mockResolvedValue({
          before: { amount: 1000 },
          after: { amount: 1200 },
          status: "applied",
          adjustmentId: "adj-1",
          idempotentReplay: true,
          receiptOutcome,
        }),
        createCorrectionRecord: vi.fn().mockResolvedValue("correction_1"),
        appendAuditEvent,
        loadContributionDetail: vi.fn().mockResolvedValue({ id: "donation_1" }),
      },
    });
    expect(appendAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        afterSummary: { amount: 1200 },
        downstreamEffects: expect.objectContaining({
          idempotentReplay: true,
          receiptOutcome: "not_required",
          receiptSnapshotId: null,
        }),
      }),
    );
  });
});
