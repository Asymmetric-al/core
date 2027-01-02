import { z } from "zod";

import { BLOCKED, BOOKS_REASON_LIMIT, policyBlockSchema } from "./answer";
import { bankEvidenceSchema } from "./reconciliation-answer";

import type { PolicyBlock } from "./answer";

export const CLOSE_CODES = [
  "period",
  "earlier_periods",
  "books_check",
  "gifts",
  "gift_changes",
  "provider_messages",
  "payouts",
  "due_releases",
  "restrictions_short",
  "released_too_much",
  "expenses",
  "shared_costs",
  "subledgers",
  "ended_disputes",
  "bank_accounts",
  "bank_accounts_at_year_end",
  "card_debt",
  "designations",
  "attestation",
  "outside_record",
  "errors",
] as const;

export type CloseCode = (typeof CLOSE_CODES)[number];

const closeItemSchema = z.object({
  kind: z.string(),
  unclearPayouts: z.number().int().positive().optional(),
  id: z.string(),
  ordinal: z.number().int().nullable(),
  date: z.iso.date().nullable(),
  amountCents: z.number().int().nullable(),
  currency: z.string().nullable(),
  state: z.string().nullable(),
  what: z.string().nullable(),
  why: z.string().nullable(),
  waitsFor: z.string().nullable(),
  shortCents: z.number().int().nullable(),
  differenceCents: z.number().int().nullable(),
});

export type CloseItem = z.infer<typeof closeItemSchema>;

const closeFindingSchema = z.object({
  code: z.enum(CLOSE_CODES),
  state: z.enum(["clear", "open", "not_built"]),
  found: z.number().int().nonnegative(),
  amountCents: z.number().int().nullable(),
  items: z.array(closeItemSchema),
});

export type CloseFinding = z.infer<typeof closeFindingSchema>;

export const CLOSE_STATEMENTS = [
  "pay_runs",
  "statements",
  "assets_in_service",
  "outside_systems",
  "promise_payments",
] as const;

const closeLiabilitySchema = z.object({
  accountId: z.string(),
  number: z.string(),
  name: z.string(),
  owedCents: z.number().int(),
});

export type CloseLiability = z.infer<typeof closeLiabilitySchema>;

export const BANK_STATUSES = [
  "reconciled",
  "not_reconciled",
  "account_not_linked",
  "account_retired",
  "evidence_changed",
  "items_open",
  "not_explained",
] as const;

const closeUnexplainedSchema = z.object({
  why: z.enum(["exception", "unlinked"]),
  bankAccount: z.string().nullable(),
  link: z.enum(["linked", "replaced", "unlinked"]),
  month: z.iso.date().nullable(),
  amountCents: z.number().int().nullable(),
});

export type CloseUnexplained = z.infer<typeof closeUnexplainedSchema>;

const closeBankAccountSchema = z.object({
  accountId: z.string(),
  number: z.string(),
  name: z.string(),
  status: z.enum(BANK_STATUSES),
  reconciledThrough: z.iso.date().nullable(),
  differenceCents: z.number().int().nullable(),
  changes: z.array(
    bankEvidenceSchema.shape.items.element.extend({
      change: z.enum(["gone", "added", "unmatched"]),
    }),
  ),
  openItemsCents: z.number().int().nonnegative(),
  takenBackCents: z.number().int().nonnegative(),
  unexplained: z.array(closeUnexplainedSchema),
  mayAccept: z.boolean(),
});

export type CloseBankAccount = z.infer<typeof closeBankAccountSchema>;

export const accountingCloseSchema = z.object({
  legalEntityId: z.string(),
  periodStart: z.iso.date(),
  closesYear: z.boolean(),
  revision: z.number().int().nonnegative(),
  viewSha256: z.string(),
  findings: z.array(closeFindingSchema),
  statements: z.array(
    z.object({ code: z.enum(CLOSE_STATEMENTS), text: z.string() }),
  ),
  liabilities: z.array(closeLiabilitySchema),
  bankAccounts: z.array(closeBankAccountSchema),
  yearEndExceptionCents: z.number().int().nullable(),
  mayAcceptExceptions: z.boolean(),
  cardsLastMonth: z.array(z.string()),
  giftsInIntake: z.number().int().nonnegative(),
  needsSomeoneElse: z.boolean(),
});

export type AccountingClose = z.infer<typeof accountingCloseSchema>;

export const accountingCloseAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: accountingCloseSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type AccountingCloseAnswer = z.infer<typeof accountingCloseAnswerSchema>;

export const closeRefusalSchema = z.enum([
  "books_not_started",
  "period_unknown",
  "close_unfinished",
  "close_needs_second_person",
  "attestation_missing",
  "card_account_unknown",
  "attestation_differs",
  "exception_not_possible",
  "exception_needs_authority",
  "exception_reason_missing",
  "exception_reason_too_long",
  "reason_missing",
  "reason_too_long",
]);

export type CloseRefusal = z.infer<typeof closeRefusalSchema>;

export const CLOSE_NEEDS_SOMEONE_ELSE =
  "Your organization asks for a second person. You prepared this close, so someone else closes the month.";

export const EXCEPTION_NEEDS_AUTHORITY =
  "Only someone who may confirm your accounting rules can accept a bank account as it is.";

const CARDS_CHANGED =
  "The accounts of your cards changed. Choose them again and check the amount.";

export const CLOSE_REFUSED: Record<CloseRefusal, string> = {
  books_not_started: "Asym doesn’t keep the books of this legal entity.",
  period_unknown: "These books don’t have this month.",
  close_unfinished:
    "Something in this month isn’t finished, so it wasn’t closed. The list says what.",
  close_needs_second_person: CLOSE_NEEDS_SOMEONE_ELSE,
  attestation_missing: "Confirm every statement before you close the month.",
  card_account_unknown: CARDS_CHANGED,
  attestation_differs: CARDS_CHANGED,
  exception_not_possible:
    "One of these bank accounts can’t be accepted as it is anymore. Check the list again.",
  exception_needs_authority: EXCEPTION_NEEDS_AUTHORITY,
  exception_reason_missing:
    "Say for each bank account why you accept it as it is.",
  exception_reason_too_long: `Keep each reason to ${BOOKS_REASON_LIMIT} characters or fewer.`,
  reason_missing: "Say what you checked.",
  reason_too_long: `Keep it to ${BOOKS_REASON_LIMIT} characters or fewer.`,
};

export const CLOSE_CHANGED =
  "Something in this month changed after you opened it, so it wasn’t closed. Check the list and confirm again.";

export const CLOSE_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you close any months.",
};

export const NO_CARDS = "We have no organization cards.";
