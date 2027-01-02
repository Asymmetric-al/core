import { z } from "zod";

import {
  BLOCKED,
  BOOKS_REASON_LIMIT,
  BOOKS_STATES,
  bookHoldSchema,
  policyBlockSchema,
} from "./answer";
import { periodStateSchema } from "./periods-answer";

import type { PolicyBlock } from "./answer";

export const bookFaultSchema = z.enum([
  "text_changed",
  "unbalanced",
  "wrong_books",
  "reversal_differs",
  "corrected_entry_missing",
  "source_differs",
  "terms_decision_differs",
  "audit_log_differs",
  "gift_entry_missing",
  "gift_posted_twice",
  "opening_missing",
  "opening_posted_twice",
  "lines_without_entry",
  "release_incomplete",
  "entry_missing",
  "source_entry_missing",
  "entry_in_other_books",
  "close_missing",
  "period_change_differs",
  "period_changes_broken",
  "entry_after_hard_close",
  "guard_missing",
  "closed_month_accepts",
  "closed_month_not_tested",
]);

export type BookFault = z.infer<typeof bookFaultSchema>;

const cents = z.number().int();

const count = z.number().int().nonnegative();

const bookFindingSchema = z.object({
  fault: bookFaultSchema,
  canSettle: z.boolean(),
  entryId: z.string().nullable(),
  entryDate: z.iso.date().nullable(),
  amountCents: cents.nullable(),
  releaseId: z.string().nullable(),
  postingIntentId: z.string().nullable(),
  periodStart: z.iso.date().nullable(),
  toState: periodStateSchema.nullable(),
  guard: z.string().nullable(),
  fundId: z.string().nullable(),
  decisionId: z.string().nullable(),
});

export type BookFinding = z.infer<typeof bookFindingSchema>;

const checkedMonthSchema = z.object({
  periodStart: z.iso.date(),
  state: periodStateSchema,
  entries: count,
  newest: z
    .object({
      entryId: z.string(),
      entryDate: z.iso.date(),
      amountCents: cents,
      postedAt: z.string(),
    })
    .nullable(),
});

export type CheckedMonth = z.infer<typeof checkedMonthSchema>;

const bookResultSchema = z.object({
  entries: count,
  periodChanges: count,
  lastEntry: z
    .object({
      entryId: z.string(),
      entryDate: z.iso.date(),
      amountCents: cents,
      postedAt: z.string(),
      postedByName: z.string().nullable(),
    })
    .nullable(),
  months: z.array(checkedMonthSchema),
  closedMonth: z.enum(["refuses", "accepts", "not_tested", "none_to_test"]),
  findings: z.array(bookFindingSchema),
  findingsTotal: count,
  settledBefore: count,
  canPass: z.boolean(),
});

export type BookResult = z.infer<typeof bookResultSchema>;

const currentResultSchema = bookResultSchema.extend({
  resultSha256: z.string().length(64),
});

export type CurrentBookResult = z.infer<typeof currentResultSchema>;

const earlierCheckSchema = bookResultSchema.extend({
  sequence: z.number().int().positive(),
  ended: z.enum(["passed", "failed"]),
  reason: z.string().nullable(),
  recordedAt: z.string(),
  recordedByName: z.string().nullable(),
  commandId: z.string(),
});

export type EarlierBookCheck = z.infer<typeof earlierCheckSchema>;

export const bookCheckSchema = z.object({
  legalEntityId: z.string(),
  state: z.enum(BOOKS_STATES),
  hold: bookHoldSchema.nullable(),
  mayCheck: z.boolean(),
  progress: z
    .object({
      sequence: count,
      entries: count,
      checked: count,
      lastEntryId: z.string().nullable(),
      complete: z.boolean(),
    })
    .nullable(),
  result: currentResultSchema.nullable(),
  earlier: z.array(earlierCheckSchema),
});

export type BookCheck = z.infer<typeof bookCheckSchema>;

export const bookCheckAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), check: bookCheckSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type BookCheckAnswer = z.infer<typeof bookCheckAnswerSchema>;

export const bookCheckRefusalSchema = z.enum([
  "books_not_started",
  "books_not_held",
  "entry_unknown",
  "nothing_left",
  "check_not_complete",
  "months_not_looked_at",
  "findings_not_settled",
  "reason_missing",
  "reason_too_long",
]);

export type BookCheckRefusal = z.infer<typeof bookCheckRefusalSchema>;

export const BOOK_CHECK_REFUSED: Record<BookCheckRefusal, string> = {
  books_not_started: "Asym doesn’t keep the books of this legal entity.",
  books_not_held: "These books don’t need a check any more.",
  entry_unknown:
    "The check lost its place in these books. Reload the page and continue.",
  nothing_left: "Every entry was already checked.",
  check_not_complete: "Some entries haven’t been checked yet. Continue first.",
  months_not_looked_at: "Confirm that you looked at these months.",
  findings_not_settled: "Say what you will do about what is missing.",
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${BOOKS_REASON_LIMIT} characters or fewer.`,
};

export const BOOK_CHECK_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Accounting setup hasn’t started, so there’s no check.",
};

export const BOOK_CHECK_CHANGED =
  "The books or their check changed since you looked, so nothing was confirmed. Check what it says now.";

export const bookPartCheckedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  sequence: count,
  lastEntryId: z.string(),
  entries: z.number().int().positive(),
  findings: count,
  more: z.boolean(),
});

export type BookPartChecked = z.infer<typeof bookPartCheckedSchema>;

export const bookCheckEndedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  sequence: z.number().int().positive(),
  ended: z.enum(["passed", "failed"]),
});

export type BookCheckEnded = z.infer<typeof bookCheckEndedSchema>;
