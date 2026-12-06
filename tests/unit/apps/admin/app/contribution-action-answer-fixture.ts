import type {
  ContributionActionResult,
  ReceiptDeliveryOutcome,
} from "@asym/api/admin/contribution-operations";

export function receiptOutcome(
  status: ReceiptDeliveryOutcome["status"],
  overrides: Partial<ReceiptDeliveryOutcome> = {},
): ReceiptDeliveryOutcome {
  return {
    status,
    reason: null,
    snapshotId: null,
    affectedFields: [],
    requested: null,
    confirmed: null,
    ...overrides,
  };
}

export function actionResult(
  overrides: Partial<ContributionActionResult> = {},
): ContributionActionResult {
  return {
    canonicalContribution: {},
    auditEventId: "audit-1",
    taskIds: [],
    ...overrides,
  };
}

export function actionAnswer(
  overrides: Partial<ContributionActionResult> = {},
) {
  return { result: actionResult(overrides), requestId: "req-action" };
}

export function correctionRequestRecord(input: {
  id: string;
  status: "pending" | "approved" | "rejected" | "superseded";
  donationId?: string;
}) {
  return {
    id: input.id,
    tenantId: "tenant-1",
    donationId: input.donationId ?? "00000000-0000-4000-8000-0000000000aa",
    actionType: "amount_correction",
    payload: { amount: 150_000 },
    reason: "Donor reported the wrong amount",
    requestedByProfileId: "profile-9",
    sourceSurface: "contribution_hub",
    status: input.status,
    expectedRevision: null,
    receiptDeliveryProposal: {},
    decidedByProfileId: input.status === "pending" ? null : "profile-1",
    decidedAt: input.status === "pending" ? null : "2026-07-01T00:00:00.000Z",
    decisionReason: null,
    appliedAdjustmentId: null,
    approvalTaskId: null,
    followUpTaskId: null,
    lastReminderAt: null,
    escalatedAt: null,
    createdAt: "2026-06-30T12:00:00.000Z",
  };
}

export function decisionAnswer(input: {
  id: string;
  status: "pending" | "approved" | "rejected" | "superseded";
  result?: ContributionActionResult | null;
}) {
  return {
    request: correctionRequestRecord(input),
    result: input.result ?? null,
    idempotentReplay: false,
    requestId: "req-decision",
  };
}
