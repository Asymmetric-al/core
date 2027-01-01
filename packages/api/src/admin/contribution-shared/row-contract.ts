/**
 * Shared contribution row contract (ADR-CD-032).
 *
 * CRM donor gift history and the Contributions Hub are two surfaces over the
 * same database. Any field that appears in both surfaces must derive from this
 * contract so values, labels, formatting, and status vocabulary cannot drift.
 * Surfaces may render fewer or more fields, but overlapping fields must come
 * from `buildSharedContributionRowFields`.
 */

import { ApiHttpError } from "../../shared/api-http-error";
import { summarizeContributionDesignationSet } from "./designation-set";
import {
  normalizeSharedCurrencyCode,
  resolveSharedGiftFundName,
} from "./fund-display";
import {
  deriveSharedPostingState,
  deriveSharedReceiptDue,
  isLineBasedIntake,
  isSharedGiftDatePending,
} from "./gift-state";
import type { ReceiptDeliveryState } from "./receipt-delivery-state";
import { isSupportedCurrency, minorUnitExponent } from "../../money";
import { SETTLED_DONATION_STATUS_SET } from "../../reads/settled-donation-statuses";
import { isText } from "../../shared/json-coerce";

import type {
  ContributionDesignationSet,
  SharedContributionCorrectionState,
  SharedContributionCrmPostStatus,
  SharedContributionDesignationSummary,
  SharedContributionDispute,
  SharedContributionPaymentStatus,
  SharedContributionReceiptStatus,
  SharedContributionRefundState,
  SharedContributionRowFields,
} from "@asym/database/types";

export type {
  SharedContributionCorrectionState,
  SharedContributionCrmPostStatus,
  SharedContributionDesignationSummary,
  SharedContributionPaymentStatus,
  SharedContributionReceiptStatus,
  SharedContributionRefundState,
  SharedContributionRowFields,
} from "@asym/database/types";

export interface SharedContributionDonationInput {
  id: string;
  donor_id: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  amount: number;
  currency: string;
  status: string | null;
  gift_date: string | null;
  refund_amount: number;
  refunded_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** Recurrence signals for the shared recurring link state (ADR-CD-007). */
  is_recurring?: boolean | null;
  commitment_linked?: boolean | null;
  recurring_interval?: string | null;
  pledge_id?: string | null;
  intake_format?: string | null;
}

export interface SharedContributionDonorInput {
  id: string;
  name: string | null;
  email: string | null;
  organization?: string | null;
}

export interface SharedContributionProfileInput {
  display_name: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

export interface SharedContributionStagedGiftInput {
  id: string;
  status: string | null;
  crm_post_status: string | null;
  gift_date?: string | null;
}

export interface SharedContributionCorrectionInput {
  status: string;
}

export interface SharedContributionGiverInput {
  isAnonymous: boolean;
  withheld: boolean;
  pledgeLinked: boolean;
  intakeContact: {
    firstName: string | null;
    lastName: string | null;
    email: string | null;
  } | null;
}

export const WITHHELD_GIVER_NAME = "Anonymous";

export const UNKNOWN_GIVER_NAME = "Unknown donor";

export interface SharedContributionRefundBasis {
  originalAmountCents: number;
  correctionCents?: number | null;
}

export interface BuildSharedContributionRowFieldsInput {
  donation: SharedContributionDonationInput;
  donor: SharedContributionDonorInput | null;
  profile: SharedContributionProfileInput | null;
  fund: {
    id: string;
    name: string | null;
    missionary_id?: string | null;
    missionary_name?: string | null;
    system_purpose?: string | null;
  } | null;
  missionary: { id: string; display_name: string | null } | null;
  stagedGift: SharedContributionStagedGiftInput | null;
  corrections?: SharedContributionCorrectionInput[];
  /** Original provider charge when donation.amount contains corrected values. */
  refundBasis?: SharedContributionRefundBasis;
  amountNetOfRefunds?: boolean;
  isPosted?: boolean;
  recordedOutsideAsym?: boolean;
  dispute?: SharedContributionDispute;
  /**
   * Full designation set when the caller has loaded allocation lines. When
   * provided, the designation summary derives from the set (ADR-CD-008);
   * otherwise a single-line summary is built from the fund/missionary inputs.
   */
  designationSet?: ContributionDesignationSet;
  giver?: SharedContributionGiverInput;
}

export interface SharedContributionRowContract extends SharedContributionRowFields {
  receiptSuppressed?: true;
}

/** True when the gift's receipts are suppressed (the server will not send one). */
export function isSharedReceiptSuppressed(
  shared: SharedContributionRowFields,
  delivery?: ReceiptDeliveryState | null,
): boolean {
  if (delivery?.state === "withheld" && delivery.reason === "contact_blocked") {
    return !(
      delivery.canRetrySuppressed &&
      delivery.attemptId &&
      delivery.factsVersion !== null &&
      shared.receiptStatus === "not_sent"
    );
  }

  if (
    delivery &&
    (delivery.factsVersion ?? 0) > 1 &&
    delivery.reason !== "contact_blocked" &&
    delivery.reason !== "needs_review"
  ) {
    return false;
  }

  return "receiptSuppressed" in shared && shared.receiptSuppressed === true;
}

export function projectCurrentReceiptFields(
  shared: SharedContributionRowFields,
  receiptStatus: SharedContributionReceiptStatus,
  delivery: ReceiptDeliveryState | null,
): SharedContributionRowFields {
  if (!delivery) {
    return shared;
  }

  const projected = { ...shared, receiptStatus };

  if (isSharedReceiptSuppressed(projected, delivery)) {
    projected.receiptSuppressed = true;
  } else {
    delete projected.receiptSuppressed;
  }

  if (delivery.state === "not_due") {
    projected.receiptDue = "not_due";
  } else {
    delete projected.receiptDue;
  }

  return projected;
}

export {
  normalizeSharedCurrencyCode,
  resolveSharedDesignationLabel,
  resolveSharedFundDisplayName,
  SHARED_FEE_COVER_FUND_NAME,
  SHARED_NO_FUND_LABEL,
  SHARED_UNNAMED_FUND_NAME,
  SHARED_UNNAMED_WORKER_NAME,
} from "./fund-display";

export const SHARED_PAYMENT_STATUS_LABELS: Record<
  SharedContributionPaymentStatus,
  string
> = {
  completed: "Completed",
  pending: "Pending",
  failed: "Failed",
  refunded: "Refunded",
  reversed: "Reversed",
};

export const SHARED_RECEIPT_STATUS_LABELS: Record<
  SharedContributionReceiptStatus,
  string
> = {
  sent: "Sent",
  // "Queued", not "Pending": it sits beside the gift's own Pending status.
  pending: "Queued",
  failed: "Failed",
  not_sent: "Not sent",
  unavailable: "Unavailable",
};

export const SHARED_CRM_POST_STATUS_LABELS: Record<
  SharedContributionCrmPostStatus,
  string
> = {
  not_required: "Not required",
  queued: "Queued",
  posted: "Posted",
  failed: "Failed",
  blocked: "Blocked",
};

export const SHARED_REFUND_STATE_LABELS: Record<
  SharedContributionRefundState,
  string
> = {
  none: "No refund",
  partial_refund: "Partially refunded",
  refunded: "Refunded",
};

export const SHARED_CORRECTION_STATE_LABELS: Record<
  SharedContributionCorrectionState,
  string
> = {
  none: "No corrections",
  pending: "Correction pending",
  applied: "Correction applied",
};

const MAX_AMOUNT_FORMATTERS = 8;
const ASCII_CURRENCY_CODE = /^[A-Za-z]{3}$/;
const amountFormatters = new Map<string, Intl.NumberFormat>();

function createAmountFormatter(currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  });
}

function getAmountFormatter(currency: string) {
  if (!isText(currency) || !ASCII_CURRENCY_CODE.test(currency)) {
    return createAmountFormatter(currency);
  }

  const key = currency.toUpperCase();
  const cached = amountFormatters.get(key);

  if (cached) {
    return cached;
  }

  const formatter = createAmountFormatter(key);

  if (amountFormatters.size >= MAX_AMOUNT_FORMATTERS) {
    const oldest = amountFormatters.keys().next();

    if (!oldest.done) {
      amountFormatters.delete(oldest.value);
    }
  }

  amountFormatters.set(key, formatter);

  return formatter;
}

export function contributionMajorUnits(
  amount: number,
  currencyCode: string,
): number {
  const exponent = isSupportedCurrency(currencyCode)
    ? minorUnitExponent(currencyCode)
    : 2;

  return amount / 10 ** exponent;
}

export function formatSharedContributionAmount(
  amountCents: number,
  currencyCode: string,
): string {
  return getAmountFormatter(currencyCode || "USD").format(
    contributionMajorUnits(amountCents, currencyCode),
  );
}

/**
 * Canonicalizes a raw donation status before classification. Legacy and
 * imported rows can carry casing or whitespace variants (for example
 * "Succeeded" or " completed "), and the donor and missionary readers already
 * lowercase before matching, so shared admin rows must agree.
 */
export function canonicalizeSharedPaymentStatusInput(
  status: string | null | undefined,
): string | null | undefined {
  if (status === null || status === undefined) {
    return status;
  }

  return status.trim().toLowerCase();
}

export function normalizeSharedPaymentStatus(
  status: string | null | undefined,
): SharedContributionPaymentStatus {
  const canonicalStatus = canonicalizeSharedPaymentStatusInput(status);

  if (
    canonicalStatus !== null &&
    canonicalStatus !== undefined &&
    SETTLED_DONATION_STATUS_SET.has(canonicalStatus)
  ) {
    return "completed";
  }

  if (canonicalStatus === "failed" || canonicalStatus === "refunded") {
    return canonicalStatus;
  }

  // Unknown money state is never presented as settled. Processing, pending,
  // null, and unrecognized legacy values all stay pending until confirmed.
  return "pending";
}

export function normalizeSharedCrmPostStatus(
  status: string | null | undefined,
): SharedContributionCrmPostStatus | null {
  if (
    status === "not_required" ||
    status === "queued" ||
    status === "posted" ||
    status === "failed" ||
    status === "blocked"
  ) {
    return status;
  }

  return null;
}

export function deriveSharedRefundState(
  donation: Pick<SharedContributionDonationInput, "amount" | "refund_amount">,
): SharedContributionRefundState {
  if (donation.refund_amount <= 0) {
    return "none";
  }

  return donation.refund_amount >= donation.amount
    ? "refunded"
    : "partial_refund";
}

function refundStateForRow({
  donation,
  refundBasis,
  amountNetOfRefunds,
}: BuildSharedContributionRowFieldsInput): SharedContributionRefundState {
  if (donation.refund_amount <= 0) {
    return "none";
  }

  if (refundBasis?.correctionCents === null) {
    if (amountNetOfRefunds && donation.amount > 0) {
      return "partial_refund";
    }

    throw new ApiHttpError(500, "The corrected gift amount is unavailable.");
  }

  return deriveSharedRefundState({
    amount: refundBasis
      ? refundBasis.originalAmountCents + (refundBasis.correctionCents ?? 0)
      : donation.amount,
    refund_amount: donation.refund_amount,
  });
}

/**
 * Recurring link state (ADR-CD-007): the internal recurring agreement
 * (pledge) is primary; provider recurrence without one is a reconciliation
 * gap surfaced as `provider_only`.
 */
export function deriveSharedRecurringLinkState(
  donation: Pick<
    SharedContributionDonationInput,
    | "is_recurring"
    | "commitment_linked"
    | "recurring_interval"
    | "pledge_id"
    | "intake_format"
  >,
  pledgeLinked = false,
): "agreement_linked" | "provider_only" | "none" {
  if (donation.pledge_id || pledgeLinked) {
    return "agreement_linked";
  }

  if (
    donation.is_recurring &&
    (donation.commitment_linked ?? donation.intake_format === "line_based")
  ) {
    return "agreement_linked";
  }

  if (donation.is_recurring || donation.recurring_interval) {
    return "provider_only";
  }

  return "none";
}

export function deriveSharedCorrectionState(
  corrections: SharedContributionCorrectionInput[] | undefined,
): SharedContributionCorrectionState {
  if (!corrections || corrections.length === 0) {
    return "none";
  }

  if (corrections.some((correction) => correction.status === "pending")) {
    return "pending";
  }

  if (corrections.some((correction) => correction.status === "applied")) {
    return "applied";
  }

  return "none";
}

export function deriveSharedDonorName(
  donor: SharedContributionDonorInput | null,
  profile: SharedContributionProfileInput | null,
  unnamed = WITHHELD_GIVER_NAME,
): string {
  const donorName = donor?.name?.trim();

  if (donorName) {
    return donorName;
  }

  const displayName = profile?.display_name?.trim();

  if (displayName) {
    return displayName;
  }

  const fullName = [profile?.first_name, profile?.last_name]
    .filter(Boolean)
    .join(" ")
    .trim();

  if (fullName) {
    return fullName;
  }

  const email = donor?.email?.trim() || profile?.email?.trim();

  if (email) {
    return email;
  }

  return unnamed;
}

function deriveSharedGiver(
  input: Pick<
    BuildSharedContributionRowFieldsInput,
    "donation" | "donor" | "profile" | "giver"
  >,
) {
  const { donation, donor, profile, giver } = input;

  if (!giver) {
    return {
      donorId: donor?.id ?? donation.donor_id,
      donorName: deriveSharedDonorName(donor, profile),
    };
  }

  if (giver.withheld) {
    return { donorId: null, donorName: WITHHELD_GIVER_NAME };
  }

  const contact = giver.intakeContact;

  const intakeProfile =
    !donor && !profile && contact
      ? {
          display_name: null,
          first_name: contact.firstName,
          last_name: contact.lastName,
          email: contact.email,
        }
      : profile;

  return {
    donorId: donor?.id ?? donation.donor_id,
    donorName: deriveSharedDonorName(donor, intakeProfile, UNKNOWN_GIVER_NAME),
  };
}

/**
 * Lightweight designation summary used when no allocation lines are loaded. Resolves a
 * single missionary id first, then takes the name from whichever source supplied that id,
 * so the displayed missionary id and name can never disagree (mirrors `designation-set.ts`).
 */
function buildFallbackDesignationSummary(input: {
  donation: Pick<SharedContributionDonationInput, "fund_id" | "missionary_id">;
  fund: BuildSharedContributionRowFieldsInput["fund"];
  missionary: BuildSharedContributionRowFieldsInput["missionary"];
}): SharedContributionDesignationSummary {
  const { donation, fund, missionary } = input;

  const missionaryId =
    missionary?.id ?? donation.missionary_id ?? fund?.missionary_id ?? null;

  let missionaryName: string | null = null;

  if (missionaryId !== null) {
    if (missionary?.id === missionaryId) {
      missionaryName = missionary.display_name?.trim() || null;
    } else if (fund?.missionary_id === missionaryId) {
      missionaryName = fund.missionary_name?.trim() || null;
    }
  }

  return {
    fundId: fund?.id ?? donation.fund_id,
    fundName: resolveSharedGiftFundName(donation.fund_id, fund),
    missionaryId,
    missionaryName,
    lineCount: 1,
  };
}

export function buildSharedContributionRowFields(
  input: BuildSharedContributionRowFieldsInput,
): SharedContributionRowContract {
  const { donation, fund, missionary, stagedGift, dispute } = input;
  const intakeFormat = donation.intake_format;
  const giftDate = donation.gift_date ?? "";

  const refundState = refundStateForRow(input);

  let paymentStatus: SharedContributionPaymentStatus;

  if (stagedGift?.status === "voided") {
    paymentStatus = "reversed";
  } else if (refundState === "refunded") {
    paymentStatus = "refunded";
  } else if (input.isPosted && donation.amount <= 0) {
    paymentStatus = "reversed";
  } else {
    paymentStatus = normalizeSharedPaymentStatus(donation.status);
  }

  const postingState = deriveSharedPostingState({
    intakeFormat,
    stagedStatus: stagedGift?.status,
    isPosted: input.isPosted === true,
  });

  const receiptDue = deriveSharedReceiptDue({
    intakeFormat,
    postingState,
    paymentStatus,
  });

  let receiptStatus: SharedContributionReceiptStatus = "unavailable";

  if (input.recordedOutsideAsym) {
    receiptStatus = "not_sent";
  } else if (receiptDue) {
    receiptStatus = "pending";
  }

  const row: SharedContributionRowContract = {
    donationId: donation.id,
    amountCents: donation.amount,
    currencyCode: normalizeSharedCurrencyCode(donation.currency),
    giftDate,
    ...deriveSharedGiver(input),
    designationSummary: input.designationSet
      ? summarizeContributionDesignationSet(input.designationSet)
      : buildFallbackDesignationSummary({ donation, fund, missionary }),
    paymentStatus,
    receiptStatus,
    crmPostStatus: normalizeSharedCrmPostStatus(stagedGift?.crm_post_status),
    refundState,
    refundedAmountCents: Math.max(0, donation.refund_amount),
    correctionState: deriveSharedCorrectionState(input.corrections),
    recurringLinkState: deriveSharedRecurringLinkState(
      donation,
      input.giver?.pledgeLinked,
    ),
  };

  if (input.recordedOutsideAsym) {
    row.receiptSuppressed = true;
    row.recordedOutsideAsym = true;
  }

  if (input.amountNetOfRefunds) {
    row.amountNetOfRefunds = true;
  }

  if (postingState) {
    row.postingState = postingState;
  }

  if (receiptDue) {
    row.receiptDue = receiptDue;
  }

  if (
    isSharedGiftDatePending({
      intakeFormat,
      postingState,
      giftDate,
      stagedGiftDate: stagedGift?.gift_date,
    })
  ) {
    row.giftDatePending = true;
  }

  if (dispute && isLineBasedIntake(intakeFormat)) {
    row.dispute = dispute;
  }

  return row;
}
