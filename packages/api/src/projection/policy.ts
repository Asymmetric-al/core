import { dataObject, fieldKey, isBoolean } from "./validation";
import { isSensitivityCategory } from "../field-policies/taxonomy";

import type {
  ProjectionBinding,
  ProjectionCeiling,
  ProjectionRecord,
} from "./types";
import type { FieldPolicyRow, FieldPolicySet } from "../field-policies/reader";

const processors = new Set([
  "stripe_charge_id",
  "stripe_customer_id",
  "stripe_subscription_id",
  "stripe_payment_intent_id",
  "stripe_payment_method_id",
  "stripe_refund_ids",
]);

const restricted = new Set(["internal", "care", "security"]);

export const reservedReceipts = new Set([
  "receipts",
  "gift_receipt_records",
  "contribution_receipt_snapshots",
]);

const policyKeys = [
  "recordType",
  "fieldKey",
  "surface",
  "tenantId",
  "visible",
  "editable",
  "exportable",
  "sensitivityCategory",
] as const;

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function ownValue(
  target: ProjectionRecord,
  key: string,
): { ok: true; value: unknown } | { ok: false } {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);

  if (!descriptor || !("value" in descriptor)) {
    return { ok: false };
  }

  return { ok: true, value: descriptor.value };
}

function policySnapshot(
  value: FieldPolicyRow | undefined,
): FieldPolicyRow | undefined {
  if (!dataObject(value)) {
    return undefined;
  }

  const recordTypeEntry = ownValue(value, "recordType");
  const fieldKeyEntry = ownValue(value, "fieldKey");
  const surfaceEntry = ownValue(value, "surface");
  const tenantIdEntry = ownValue(value, "tenantId");
  const visibleEntry = ownValue(value, "visible");
  const editableEntry = ownValue(value, "editable");
  const exportableEntry = ownValue(value, "exportable");
  const sensitivityEntry = ownValue(value, "sensitivityCategory");

  if (
    !recordTypeEntry.ok ||
    !fieldKeyEntry.ok ||
    !surfaceEntry.ok ||
    !tenantIdEntry.ok ||
    !visibleEntry.ok ||
    !editableEntry.ok ||
    !exportableEntry.ok ||
    !sensitivityEntry.ok
  ) {
    return undefined;
  }

  if (
    !isString(recordTypeEntry.value) ||
    !isString(fieldKeyEntry.value) ||
    !isString(surfaceEntry.value) ||
    (tenantIdEntry.value !== null && !isString(tenantIdEntry.value)) ||
    !isBoolean(visibleEntry.value) ||
    !isBoolean(editableEntry.value) ||
    !isBoolean(exportableEntry.value) ||
    !isSensitivityCategory(sensitivityEntry.value)
  ) {
    return undefined;
  }

  return {
    recordType: recordTypeEntry.value,
    fieldKey: fieldKeyEntry.value,
    surface: surfaceEntry.value,
    tenantId: tenantIdEntry.value,
    visible: visibleEntry.value,
    editable: editableEntry.value,
    exportable: exportableEntry.value,
    sensitivityCategory: sensitivityEntry.value,
  };
}

/** Loaded static ceiling must be stable. A changing lookup cannot produce admission. */
export function admits(
  policies: FieldPolicySet,
  key: string,
  auth: {
    binding: Pick<
      ProjectionBinding,
      | "surface"
      | "operation"
      | "recordType"
      | "contextRef"
      | "contextRevision"
      | "purpose"
    >;
    ceiling: ProjectionCeiling;
  },
): boolean {
  if (!fieldKey(key)) {
    return false;
  }

  const first = policySnapshot(policies.get(key));
  const second = policySnapshot(policies.get(key));

  if (
    !first ||
    !second ||
    policyKeys.some((part) => first[part] !== second[part])
  ) {
    return false;
  }

  const { binding, ceiling } = auth;

  if (
    first.recordType !== binding.recordType ||
    first.surface !== binding.surface ||
    first.fieldKey !== key ||
    first.tenantId !== null
  ) {
    return false;
  }

  const exporting =
    binding.operation === "bulk_export" || binding.surface === "export";

  if (
    (exporting || binding.surface !== "mission_control") &&
    restricted.has(first.sensitivityCategory)
  ) {
    return false;
  }

  if (processors.has(key)) {
    const finance = ceiling.finance;

    if (
      exporting ||
      binding.surface !== "mission_control" ||
      !finance ||
      finance.kind !== "processor_identifier_read" ||
      finance.contextRef !== binding.contextRef ||
      finance.contextRevision !== binding.contextRevision ||
      finance.purpose !== binding.purpose
    ) {
      return false;
    }
  }

  return exporting
    ? first.exportable && ceiling.exportableFields.includes(key)
    : first.visible && ceiling.readableFields.includes(key);
}
