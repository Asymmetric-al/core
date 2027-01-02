import type { Json } from "@asym/database/types";
import { z } from "zod";

import { sharedReviewReasonSummary } from "../contribution-shared/gift-state-labels";

import type { MissionControlIssueType, MissionControlUrgency } from "./types";

export const ATTENTION_DESTINATIONS = [
  "payment_settings",
  "monthly_gifts",
  "stopping_monthly_gifts",
  "parked_payments",
] as const;

export type AttentionDestination = (typeof ATTENTION_DESTINATIONS)[number];

export const FOLLOW_UP_ANSWERS = [
  "in_place",
  "not_in_place",
  "dismissed",
] as const;

export type FollowUpAnswer = (typeof FOLLOW_UP_ANSWERS)[number];

const attentionDetailsSchema = z.object({
  contributionId: z.string().optional(),
  donorId: z.string().optional(),
  destination: z.enum(ATTENTION_DESTINATIONS).optional().catch(undefined),
  answers: z.array(z.enum(FOLLOW_UP_ANSWERS)).optional().catch(undefined),
});

export interface NeedsAttentionRow {
  id: string;
  task_id: string | null;
  issue_type: string;
  urgency: string;
  status: string;
  summary: string;
  dedupe_key: string;
  first_seen_at: string;
  last_seen_at: string;
  details: Json | null;
}

export interface NeedsAttentionItem {
  id: string;
  taskId: string | null;
  issueType: string;
  issueLabel: string;
  urgency: MissionControlUrgency;
  status: string;
  summary: string;
  contributionId: string | null;
  donorId: string | null;
  destination: AttentionDestination | null;
  answers: FollowUpAnswer[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface NeedsAttentionGroup {
  key: string;
  title: string;
  urgency: MissionControlUrgency;
  count: number;
  items: NeedsAttentionItem[];
}

const URGENCY_ORDER: Record<MissionControlUrgency, number> = {
  critical: 0,
  high: 1,
  normal: 2,
};

type AttentionIssueType =
  | MissionControlIssueType
  | "payment_event_deferred"
  | "payment_unmatched"
  | "payment_refund_review"
  | "payment_dispute"
  | "receipt_answer_missing"
  | "payment_account_disconnected"
  | "payment_account_restricted"
  | "recurring_request_unconfirmed"
  | "recurring_reconciliation"
  | "recurring_retry_fired"
  | "recurring_skip_paid"
  | "recurring_pause_paid"
  | "recurring_subscription_conflict"
  | "recurring_resume_blocked"
  | "recurring_collection_changed"
  | "recurring_pause_overran"
  | "recurring_line_not_ended";

const ISSUE_LABELS = new Map<string, string>(
  Object.entries({
    payment_event_deferred: "Payment review",
    payment_unmatched: "Unmatched payment",
    payment_refund_review: "Refund review",
    payment_dispute: "Payment dispute",
    receipt_answer_missing: "Receipt waiting",
    payment_account_disconnected: "Payment account disconnected",
    payment_account_restricted: "Payment account restricted",
    recurring_request_unconfirmed: "Monthly gift request",
    recurring_reconciliation: "Monthly payment review",
    recurring_retry_fired: "Unexpected monthly payment",
    recurring_skip_paid: "Paid on a skipped date",
    recurring_pause_paid: "Paid while paused",
    recurring_subscription_conflict: "Monthly gift status",
    recurring_resume_blocked: "Monthly gift restart",
    recurring_collection_changed: "Monthly gift changed outside Core",
    recurring_pause_overran: "Monthly gift not taken",
    recurring_line_not_ended: "Monthly gift part not ended",
    receipt_failed: "Receipt",
    statement_failed: "Statement",
    donor_notification_failed: "Donor notification",
    crm_post_failed: "CRM post",
    provider_failed: "Provider",
    failed_refund: "Refund",
    pending_refund: "Pending refund",
    correction_review: "Correction review",
    batch_completed_with_issues: "Batch issue",
    missing_donor: "Missing donor",
    missing_designation: "Missing designation",
    staged_gift_review: "Staged gift review",
    recurring_gift_issue: "Recurring gift",
  } satisfies Partial<Record<AttentionIssueType, string>>),
);

export function formatAttentionIssueLabel(issueType: string): string {
  return ISSUE_LABELS.get(issueType) ?? issueType.replaceAll("_", " ");
}

const PARKED_PAYMENT_ISSUE_TYPES = new Set<string>([
  "payment_event_deferred",
  "payment_unmatched",
  "payment_refund_review",
  "payment_dispute",
] satisfies AttentionIssueType[]);

function destinationWithoutGift(
  issueType: string,
  contributionId: string | null,
): AttentionDestination | null {
  return contributionId === null && PARKED_PAYMENT_ISSUE_TYPES.has(issueType)
    ? "parked_payments"
    : null;
}

/**
 * Issue kinds from retired integrations. CRM posting to the old CRM is
 * retired (Asym Postgres owns CRM truth), so its past failures are history
 * on each gift, not work anyone can do. Needs Attention leaves them out at
 * the source, so every surface (the Contributions hub, Home) shows the same
 * actionable list; the attention rows themselves are kept.
 */
export const RETIRED_NEEDS_ATTENTION_ISSUE_TYPES: readonly MissionControlIssueType[] =
  ["crm_post_failed"];

const RETIRED_ISSUE_TYPE_SET = new Set<string>(
  RETIRED_NEEDS_ATTENTION_ISSUE_TYPES,
);

/** Needs Attention entries staff can act on: retired issue kinds dropped. */
export function withoutRetiredNeedsAttention<T extends { issueType: string }>(
  items: readonly T[],
): T[] {
  return items.filter((item) => !RETIRED_ISSUE_TYPE_SET.has(item.issueType));
}

function normalizeUrgency(value: string): MissionControlUrgency {
  if (value === "critical" || value === "high" || value === "normal") {
    return value;
  }

  return "normal";
}

function nonEmptyString(value: string | undefined): string | null {
  return value && value.trim().length > 0 ? value : null;
}

export function mapNeedsAttentionRow(
  row: NeedsAttentionRow,
): NeedsAttentionItem {
  const issueType = row.issue_type;
  const parsedDetails = attentionDetailsSchema.safeParse(row.details);
  const details = parsedDetails.success ? parsedDetails.data : {};
  const contributionId = nonEmptyString(details.contributionId);

  return {
    id: row.id,
    taskId: row.task_id,
    issueType,
    issueLabel: ISSUE_LABELS.get(issueType) ?? issueType,
    urgency: normalizeUrgency(row.urgency),
    status: row.status,
    summary: row.summary,
    contributionId,
    donorId: nonEmptyString(details.donorId),
    destination:
      details.destination ?? destinationWithoutGift(issueType, contributionId),
    answers: details.answers ?? [],
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

export const NEEDS_ATTENTION_LIMIT = 100;

export interface GiftUnderReviewRow {
  id: string;
  donation_id: string;
  review_reason: string | null;
  created_at: string;
  updated_at: string;
}

export function mapGiftUnderReview(
  row: GiftUnderReviewRow,
): NeedsAttentionItem {
  const issueType = "staged_gift_review";

  return {
    id: `staged:${row.id}`,
    taskId: null,
    issueType,
    issueLabel: ISSUE_LABELS.get(issueType) ?? issueType,
    urgency: "normal",
    status: "open",
    summary: sharedReviewReasonSummary(row.review_reason),
    contributionId: row.donation_id,
    donorId: null,
    destination: null,
    answers: [],
    firstSeenAt: row.created_at,
    lastSeenAt: row.updated_at,
  };
}

export function mergeGiftsUnderReview(
  items: readonly NeedsAttentionItem[],
  gifts: readonly NeedsAttentionItem[],
) {
  const named = new Set(items.map((item) => item.contributionId));

  const waiting = gifts.filter((gift) => !named.has(gift.contributionId));
  const placesLeft = Math.max(0, NEEDS_ATTENTION_LIMIT - items.length);

  return {
    items: [...items, ...waiting.slice(0, placesLeft)].sort(
      (left, right) =>
        Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt),
    ),
    hasMore: waiting.length > placesLeft,
  };
}

export function buildNeedsAttentionGroups(
  items: NeedsAttentionItem[],
): NeedsAttentionGroup[] {
  const groupByKey = new Map<string, NeedsAttentionGroup>();

  for (const item of items) {
    const key = `${item.urgency}:${item.issueType}`;
    const existing = groupByKey.get(key);

    if (existing) {
      existing.items.push(item);
      existing.count += 1;
      continue;
    }

    groupByKey.set(key, {
      key,
      title: item.issueLabel,
      urgency: item.urgency,
      count: 1,
      items: [item],
    });
  }

  return [...groupByKey.values()].sort((left, right) => {
    const urgencyDelta =
      URGENCY_ORDER[left.urgency] - URGENCY_ORDER[right.urgency];

    if (urgencyDelta !== 0) {
      return urgencyDelta;
    }

    return left.title.localeCompare(right.title);
  });
}
