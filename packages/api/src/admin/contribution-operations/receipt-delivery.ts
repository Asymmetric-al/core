import { FIRST_RECEIPT_NOT_GONE_REASON } from "./catalog";
import { ApiHttpError } from "../../shared/http-errors";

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
  const defaultChoice = DELIVERY_CHOICES.includes(
    row?.default_choice as ReceiptDeliveryChoice,
  )
    ? (row?.default_choice as ReceiptDeliveryChoice)
    : "email";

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

export function evaluateReceiptDeliveryOptions(input: {
  policy: TenantReceiptDeliveryPolicy;
  donor: ReceiptDeliveryDonorContext;
  actorCapabilities: string[];
  firstReceiptNotGone?: boolean;
}): {
  options: ReceiptDeliveryOption[];
  defaultChoice: ReceiptDeliveryChoice | null;
} {
  const { policy, donor, actorCapabilities } = input;

  let emailBlockedReason: string | null = null;
  if (!donor.email?.trim()) {
    emailBlockedReason = "The donor has no email address on file.";
  } else if (donor.doNotContact) {
    emailBlockedReason =
      "The donor asked for no contact. Email receipts are blocked.";
  } else if (!actorCapabilities.includes(policy.emailCapability)) {
    emailBlockedReason = `Sending updated receipt emails requires ${policy.emailCapability}.`;
  }

  const pdfBlockedReason = actorCapabilities.includes(policy.pdfCapability)
    ? null
    : `Generating updated receipt PDFs requires ${policy.pdfCapability}.`;

  let deferBlockedReason: string | null = null;
  if (input.firstReceiptNotGone) {
    deferBlockedReason = FIRST_RECEIPT_NOT_GONE_REASON;
  } else if (policy.requireDeliveryAction) {
    deferBlockedReason =
      "Deferring the updated receipt is not allowed; this organization requires email delivery or PDF generation for receipt-affecting corrections.";
  } else if (!policy.allowDefer) {
    deferBlockedReason =
      "Deferring the updated receipt is not allowed; this organization requires a receipt action for receipt-affecting corrections.";
  }

  const options: ReceiptDeliveryOption[] = [
    {
      choice: "email",
      available: emailBlockedReason === null,
      blockedReason: emailBlockedReason,
    },
    {
      choice: "pdf",
      available: pdfBlockedReason === null,
      blockedReason: pdfBlockedReason,
    },
    {
      choice: "defer",
      available: deferBlockedReason === null,
      blockedReason: deferBlockedReason,
    },
  ];

  const availability = new Map(
    options.map((option) => [option.choice, option.available]),
  );
  const fallbackOrder: ReceiptDeliveryChoice[] = [
    policy.defaultChoice,
    "pdf",
    "defer",
    "email",
  ];
  const defaultChoice =
    fallbackOrder.find((choice) => availability.get(choice)) ?? null;

  return { options, defaultChoice };
}

/**
 * Server-side validation of a staff delivery selection. The UI only shows
 * allowed choices, but policy enforcement never trusts client state.
 */
export function validateReceiptDeliverySelection(input: {
  policy: TenantReceiptDeliveryPolicy;
  donor: ReceiptDeliveryDonorContext;
  actorCapabilities: string[];
  selection: ReceiptDeliverySelection;
  firstReceiptNotGone?: boolean;
}): void {
  const { options } = evaluateReceiptDeliveryOptions(input);
  const option = options.find(
    (candidate) => candidate.choice === input.selection.choice,
  );
  if (!option) {
    throw new ApiHttpError(400, "Unknown receipt delivery choice.");
  }
  if (!option.available) {
    throw new ApiHttpError(
      option.blockedReason?.includes("requires") ? 403 : 400,
      option.blockedReason ?? "Receipt delivery choice unavailable.",
    );
  }

  if (
    input.selection.choice === "defer" &&
    input.policy.deferReasonRequired &&
    !input.selection.deferReason?.trim()
  ) {
    throw new ApiHttpError(
      400,
      "A reason is required when deferring the updated receipt.",
    );
  }
}

/**
 * The requester proposes a delivery action; the approver confirms or changes
 * it at approval time (ADR-CD-030). Both values stay visible in the result.
 */
export function resolveConfirmedReceiptDelivery(input: {
  proposal: ReceiptDeliverySelection | null;
  approverSelection: ReceiptDeliverySelection | null;
}): {
  requested: ReceiptDeliverySelection | null;
  confirmed: ReceiptDeliverySelection | null;
  changedByApprover: boolean;
} {
  const confirmed = input.approverSelection ?? input.proposal;
  const changedByApprover =
    input.approverSelection !== null &&
    input.proposal !== null &&
    (input.approverSelection.choice !== input.proposal.choice ||
      (input.approverSelection.deferReason ?? null) !==
        (input.proposal.deferReason ?? null));

  return {
    requested: input.proposal,
    confirmed: confirmed ?? null,
    changedByApprover,
  };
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
  value: unknown,
): ResolvedReceiptDeliverySelection | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const choice = record.choice;
  if (choice !== "email" && choice !== "pdf" && choice !== "defer") {
    return null;
  }
  return {
    choice,
    deferReason:
      typeof record.deferReason === "string" ? record.deferReason : null,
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
