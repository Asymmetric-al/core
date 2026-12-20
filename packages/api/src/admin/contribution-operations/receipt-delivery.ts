import { ApiHttpError } from "../../shared/http-errors";
import { isObjectValue, isText } from "../../shared/json-coerce";

import type { Json } from "@asym/database/types";
import type { ContributionAdjustmentEffectiveValues } from "../contribution-shared/effective-values";

/**
 * Updated receipt delivery policy (ADR-CD-029 / ADR-CD-030 / ADR-CD-031).
 *
 * When a correction changes values already represented on a sent receipt,
 * staff choose at correction time: email (only when the donor has an address
 * and permits contact), PDF, or defer with a reason where policy permits.
 * A receipt is never auto-sent just because a correction was saved, a donor’s no-contact request blocks delivery, and the policy is enforced server-side.
 */

export type ReceiptDeliveryChoice = "email" | "pdf" | "defer";

export interface ReceiptDeliverySelection {
  choice: ReceiptDeliveryChoice;
  deferReason?: string | null;
}

export interface TenantReceiptDeliveryPolicy {
  defaultChoice: ReceiptDeliveryChoice;
  allowDefer: boolean;
  deferReasonRequired: boolean;
  /** When true, receipt-affecting corrections must select email or PDF. */
  requireDeliveryAction: boolean;
  /** Capability required to send updated receipt emails. */
  emailCapability: string;
  /** Capability required to generate updated receipt PDFs. */
  pdfCapability: string;
}

export interface TenantReceiptDeliveryPolicyRow {
  default_choice?: string | null;
  allow_defer?: boolean | null;
  defer_reason_required?: boolean | null;
  require_delivery_action?: boolean | null;
  email_capability?: string | null;
  pdf_capability?: string | null;
}

const DELIVERY_CHOICES: ReceiptDeliveryChoice[] = ["email", "pdf", "defer"];

export function resolveTenantReceiptDeliveryPolicy(
  row: TenantReceiptDeliveryPolicyRow | null | undefined,
): TenantReceiptDeliveryPolicy {
  const requestedChoice = row?.default_choice;

  const defaultChoice =
    DELIVERY_CHOICES.find((choice) => choice === requestedChoice) ?? "email";

  return {
    defaultChoice,
    allowDefer: row?.allow_defer ?? true,
    deferReasonRequired: row?.defer_reason_required ?? true,
    requireDeliveryAction: row?.require_delivery_action ?? false,
    emailCapability: row?.email_capability ?? "contributions.manage_receipts",
    pdfCapability: row?.pdf_capability ?? "contributions.manage_receipts",
  };
}

/**
 * Which receipt-visible fields a correction changes (ADR-CD-013). Used so
 * staff see what changed before choosing a delivery action.
 */
export function computeReceiptAffectedFields(
  effectiveValues: ContributionAdjustmentEffectiveValues,
): string[] {
  const fields: string[] = [];

  if (effectiveValues.amountCents !== undefined) {
    fields.push("amount");
  }

  if (
    effectiveValues.fundId !== undefined ||
    effectiveValues.missionaryId !== undefined ||
    effectiveValues.designationLines !== undefined
  ) {
    fields.push("designation");
  }

  if (effectiveValues.paymentStatus !== undefined) {
    fields.push("payment status");
  }

  return fields;
}

export interface ReceiptDeliveryDonorContext {
  email: string | null;
  doNotEmail: boolean;
  doNotContact: boolean;
}

export interface ReceiptDeliveryOption {
  choice: ReceiptDeliveryChoice;
  available: boolean;
  blockedReason: string | null;
}

/**
 * A fully-resolved delivery selection as parsed from stored payloads —
 * `deferReason` is always materialized (`null` when absent).
 */
export type ResolvedReceiptDeliverySelection = ReceiptDeliverySelection & {
  deferReason: string | null;
};

/** Parses an untyped payload field into a delivery selection, if present. */
export function parseReceiptDeliverySelection(
  value: Json | undefined,
): ResolvedReceiptDeliverySelection | null {
  if (!isObjectValue(value) || !("choice" in value)) {
    return null;
  }

  const { choice } = value;

  if (choice !== "email" && choice !== "pdf" && choice !== "defer") {
    return null;
  }

  return {
    choice,
    deferReason:
      "deferReason" in value && isText(value.deferReason)
        ? value.deferReason
        : null,
  };
}

export interface ReceiptDeliveryOutcome {
  status:
    | "emailed"
    | "pdf_generated"
    | "deferred"
    | "blocked"
    | "not_required"
    | "failed"
    | "pending"
    | "superseded"
    | "bounced"
    | "unrecognized";
  reason: string | null;
  snapshotId: string | null;
  affectedFields: string[];
  requested: ReceiptDeliverySelection | null;
  confirmed: ReceiptDeliverySelection | null;
}

export function holdsReceiptSnapshotPdfCapability(input: {
  policy: TenantReceiptDeliveryPolicy;
  viewerCapabilities: readonly string[];
}): boolean {
  return input.viewerCapabilities.includes(input.policy.pdfCapability);
}

export function assertReceiptSnapshotPdfCapability(input: {
  policy: TenantReceiptDeliveryPolicy;
  viewerCapabilities: string[];
}): void {
  if (!holdsReceiptSnapshotPdfCapability(input)) {
    throw new ApiHttpError(
      403,
      `Forbidden: requires ${input.policy.pdfCapability}`,
    );
  }
}
