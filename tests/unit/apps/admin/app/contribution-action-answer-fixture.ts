import type { JsonObject } from "../../../../../apps/admin/lib/value-guards";
import {
  isJsonObject,
  isObjectValue,
  isString,
} from "../../../../../apps/admin/lib/value-guards";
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

function isActionBody(
  value: unknown,
): value is JsonObject & { payload: JsonObject } {
  return isJsonObject(value) && isJsonObject(value.payload);
}

export function readActionBody(init: unknown) {
  if (!isObjectValue(init) || !("body" in init) || !isString(init.body)) {
    throw new Error("Expected a serialized contribution action");
  }

  const body: unknown = JSON.parse(init.body);

  if (!isActionBody(body)) {
    throw new Error("Expected a contribution action object");
  }

  return body;
}
