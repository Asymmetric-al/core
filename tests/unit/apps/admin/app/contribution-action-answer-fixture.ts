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
