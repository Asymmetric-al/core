import {
  getContributionReceiptSendBlock,
  receiptStatusForAction,
} from "@asym/api/admin/contribution-operations/catalog";
import {
  formatSharedContributionAmount,
  receiptDeliveryAction,
  resolveSharedDesignationLabel,
  sharedGiftMoneyBucket,
  sharedGiftStatus,
  SHARED_NO_FUND_LABEL,
  SHARED_UNNAMED_WORKER_NAME,
} from "@asym/api/admin/contribution-shared";
import { foldForSearch } from "@asym/lib/search-text";

import { isString } from "../_lib/route-guards";

import type { Contribution, ContributionDisplayStatus } from "./types";

/**
 * Pure read-model helpers for the Contributions Hub: donor labels, the
 * search predicate and the summary totals. Money stays in integer cents and
 * every amount is formatted through `formatSharedContributionAmount`.
 */

/**
 * Safety ceiling for the hub's client-side table. The hub filters, sorts and
 * totals in the browser, so it loads every page through the server cursor;
 * past this many gifts it stops and labels the totals as covering the most
 * recent gifts only.
 */
export const ADMIN_CONTRIBUTIONS_LOAD_CEILING = 5000;

/**
 * True when the loaded list reached the ceiling, so totals and filters cover
 * only the most recent gifts rather than every gift on record.
 */
export function isContributionLoadCapped(rowCount: number): boolean {
  return rowCount >= ADMIN_CONTRIBUTIONS_LOAD_CEILING;
}

export function contributionDonorLabel(contribution: Contribution): string {
  if (contribution.giverWithheld) {
    return "Anonymous";
  }

  return contribution.donorName || contribution.donorEmail || "Unknown donor";
}

export const ASKED_TO_BE_ANONYMOUS = "Asked to be anonymous";

export function contributionAskedForAnonymity(
  contribution: Contribution,
): boolean {
  return contribution.isAnonymous && !contribution.giverWithheld;
}

export function contributionDonorDetail(contribution: Contribution): string {
  if (contribution.giverWithheld) {
    return "Donor details hidden";
  }

  return (
    contribution.organizationName ||
    contribution.donorEmail ||
    contribution.donorType ||
    "No donor details"
  );
}

export function contributionDesignation(contribution: Contribution) {
  const summary = contribution.shared.designationSummary;
  const goesToWorker = summary.fundId === null && summary.missionaryId !== null;

  return {
    label: resolveSharedDesignationLabel(summary),
    detail: goesToWorker ? SHARED_NO_FUND_LABEL : summary.missionaryName,
  };
}

export function contributionRecipient(
  contribution: Contribution,
): string | null {
  const { fundName, lineCount, missionaryId, missionaryName } =
    contribution.shared.designationSummary;

  if (lineCount > 1) {
    return fundName;
  }

  return missionaryId === null
    ? missionaryName
    : missionaryName || SHARED_UNNAMED_WORKER_NAME;
}

function searchableValues(contribution: Contribution): (string | null)[] {
  const designation = contributionDesignation(contribution);

  const donorValues = contribution.giverWithheld
    ? ["Anonymous"]
    : [
        contribution.donorName,
        contribution.donorEmail,
        contribution.organizationName,
      ];

  return [
    ...donorValues,
    designation.label,
    designation.detail,
    contribution.transactionId,
  ];
}

/**
 * Hub search: donor name, email and organization, fund, recipient and
 * transaction id, plus the whole gift id (the last part of the link the row
 * menu's "Copy link" copies). The gift id only matches in
 * full: its hex fragments would otherwise match ordinary name searches.
 * Anonymous gifts only match "Anonymous" so search cannot reveal who gave
 * them.
 */
export type ContributionSearchQuery =
  | string
  | readonly string[]
  | number
  | boolean
  | null
  | undefined;

export function matchesContributionSearch(
  contribution: Contribution,
  query: ContributionSearchQuery,
): boolean {
  const needle = isString(query) ? query.trim() : "";

  if (!needle) {
    return true;
  }

  if (contribution.id.toLowerCase() === needle.toLowerCase()) {
    return true;
  }

  const term = foldForSearch(needle);

  return searchableValues(contribution).some((value) =>
    value ? foldForSearch(value).includes(term) : false,
  );
}

export interface CurrencyAmount {
  currencyCode: string;
  cents: number;
}

export interface ContributionHubSummary {
  totalCount: number;
  /**
   * Money received and kept, per currency: completed gifts net of any
   * refund. A fully refunded gift adds nothing.
   */
  received: CurrencyAmount[];
  /**
   * Completed gifts by the shared payment status, the same meaning as the
   * Status filter and badge (a fully refunded gift is "Refunded").
   */
  receivedCount: number;
  /** Refunded money, per currency (full and partial refunds). */
  refunded: CurrencyAmount[];
  refundedCount: number;
  pending: CurrencyAmount[];
  pendingCount: number;
  /** Average completed gift, per currency (rounded to whole cents). */
  average: CurrencyAmount[];
  recurringCount: number;
}

function addCents(
  totals: Map<string, { cents: number; count: number }>,
  currencyCode: string,
  cents: number,
) {
  const current = totals.get(currencyCode) ?? { cents: 0, count: 0 };
  totals.set(currencyCode, {
    cents: current.cents + cents,
    count: current.count + 1,
  });
}

function toAmounts(
  totals: Map<string, { cents: number; count: number }>,
): CurrencyAmount[] {
  return [...totals.entries()].map(([currencyCode, total]) => ({
    currencyCode,
    cents: total.cents,
  }));
}

export function summarizeContributions(
  contributions: readonly Contribution[],
): ContributionHubSummary {
  const received = new Map<string, { cents: number; count: number }>();
  const refunded = new Map<string, { cents: number; count: number }>();
  const pending = new Map<string, { cents: number; count: number }>();
  let recurringCount = 0;

  for (const contribution of contributions) {
    const currencyCode = (
      contribution.shared.currencyCode || "USD"
    ).toUpperCase();

    const cents = contribution.shared.amountCents;
    const refundedCents = Math.max(0, contribution.shared.refundedAmountCents);

    if (refundedCents > 0) {
      // Recorded refunds retain the original charge basis after an amount correction.
      addCents(refunded, currencyCode, refundedCents);
    }

    const bucket = sharedGiftMoneyBucket(contribution.shared);

    if (bucket === "received") {
      const receivedCents = contribution.shared.amountNetOfRefunds
        ? Math.max(0, cents)
        : Math.max(0, cents - refundedCents);

      addCents(received, currencyCode, receivedCents);
    } else if (bucket === "pending") {
      addCents(pending, currencyCode, cents);
    }

    if (contribution.type === "Recurring") {
      recurringCount += 1;
    }
  }

  const count = (totals: typeof received) =>
    [...totals.values()].reduce((sum, total) => sum + total.count, 0);

  return {
    totalCount: contributions.length,
    received: toAmounts(received),
    receivedCount: count(received),
    refunded: toAmounts(refunded),
    refundedCount: count(refunded),
    pending: toAmounts(pending),
    pendingCount: count(pending),
    average: [...received.entries()].map(([currencyCode, total]) => ({
      currencyCode,
      cents: Math.round(total.cents / total.count),
    })),
    recurringCount,
  };
}

export function effectiveContributionStatus({
  shared,
  status,
}: Pick<Contribution, "shared" | "status">): ContributionDisplayStatus {
  const giftStatus = sharedGiftStatus(shared);

  return giftStatus === "pending" && status === "processing"
    ? "processing"
    : giftStatus;
}

/** "$1,200.00", or "$1,200.00 + €50.00" when gifts span currencies. */
export function formatCurrencyAmounts(
  amounts: readonly CurrencyAmount[],
  fallbackCurrencyCode = "USD",
): string {
  if (amounts.length === 0) {
    return formatSharedContributionAmount(0, fallbackCurrencyCode);
  }

  return amounts
    .map((amount) =>
      formatSharedContributionAmount(amount.cents, amount.currencyCode),
    )
    .join(" + ");
}

const NO_STAGED_GIFT_RECEIPT_REASON =
  "No processed gift record to send a receipt from yet.";

export interface BulkReceiptPlan {
  /**
   * Gifts the server would receipt that have no delivered receipt yet
   * (not sent, pending or failed). The batch always sends these.
   */
  ready: Contribution[];
  /**
   * Gifts the server would receipt again: a receipt already reached the
   * donor, so sending gives them a second copy. Sent only when the admin
   * opts in, matching the single-gift "Resend receipt?" confirmation.
   */
  alreadySent: Contribution[];
  /** Why the other gifts are skipped, most common reason first. */
  skipped: { reason: string; count: number }[];
  skippedCount: number;
}

const RECORDED_OUTSIDE_ASYM_RECEIPT_REASON =
  "Recorded outside Asym, so Asym sends no receipt.";

function bulkReceiptSkipReason(row: Contribution): string | null {
  if (row.shared.recordedOutsideAsym) {
    return RECORDED_OUTSIDE_ASYM_RECEIPT_REASON;
  }

  if (!row.stagedGiftId) {
    return NO_STAGED_GIFT_RECEIPT_REASON;
  }

  const block = getContributionReceiptSendBlock({
    receiptStatus: receiptStatusForAction(row.shared, row.receiptState),
    paymentStatus: row.status,
    isLineBasedGift: row.isLineBasedGift,
    stagedGiftStatus: row.stagedGiftStatus,
  });

  if (block || !row.receiptState) {
    return block?.blockedReason ?? null;
  }

  if (row.receiptState.state === "unavailable") {
    return "Delivery unavailable. Open the gift to review its receipt before sending.";
  }

  const action = receiptDeliveryAction(row.receiptState);

  if (!action.blocked) {
    return null;
  }

  return row.receiptState.state === "unknown"
    ? "Delivery unknown. Open the gift to review the earlier attempt before sending again."
    : action.description;
}

/**
 * Splits a bulk receipt selection with the server's `resend_receipt` rule
 * (`getContributionReceiptSendBlock`), so neither "Ready to send" nor
 * "Already sent" ever counts a gift the server would reject. The grid status
 * mirrors the donation status the server checks. The grid's receipt status
 * folds "suppressed" into "not_sent" for display, so the plan reads the
 * row's separate suppression flag and skips those gifts with the server's
 * own reason. Gifts whose receipt was already sent are kept apart so the
 * dialog can warn about a second copy.
 */
export function planBulkReceipt(
  rows: readonly Contribution[],
): BulkReceiptPlan {
  const ready: Contribution[] = [];
  const alreadySent: Contribution[] = [];
  const reasonCounts = new Map<string, number>();

  for (const row of rows) {
    const reason = bulkReceiptSkipReason(row);

    if (reason !== null) {
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    } else if (row.receiptStatus === "sent") {
      alreadySent.push(row);
    } else {
      ready.push(row);
    }
  }

  const skipped = [...reasonCounts]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);

  return {
    ready,
    alreadySent,
    skipped,
    skippedCount: rows.length - ready.length - alreadySent.length,
  };
}

/**
 * The gifts a bulk receipt batch sends: every first send, plus the
 * already-sent gifts only when the admin chose to send another copy.
 */
export function bulkReceiptRowsToSend(
  plan: BulkReceiptPlan,
  includeResends: boolean,
): Contribution[] {
  return includeResends ? [...plan.ready, ...plan.alreadySent] : plan.ready;
}
