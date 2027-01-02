import { z } from "zod";

import {
  CHART_LIMIT,
  chartEntrySchema,
  nativeChoicesSchema,
} from "./native-choices";
import { OPENING_LINE_LIMIT, openingPackageSchema } from "./opening-package";

export const ACCOUNTING_AUTHORITIES = [
  { authority: "source_records", status: "not_available" },
  { authority: "payment_processor", status: "not_available" },
  { authority: "bank", status: "not_set_up" },
  { authority: "asym_release", status: "not_available" },
] as const;

const accountingAuthoritySchema = z.object({
  authority: z.enum([
    "source_records",
    "payment_processor",
    "bank",
    "asym_release",
  ]),
  status: z.enum(["not_available", "not_set_up"]),
});

export type AccountingAuthority = z.infer<typeof accountingAuthoritySchema>;

export const accountingSourceSchema = z.object({
  source: z.enum([
    "posted_contributions",
    "credit_adjustments",
    "deposit_groups",
    "expense_handoffs",
  ]),
  status: z.enum([
    "ready",
    "partly_ready",
    "not_recorded",
    "disabled",
    "contract_unsupported",
    "entity_not_attributed",
    "evidence_stale",
  ]),
});

export type AccountingSource = z.infer<typeof accountingSourceSchema>;

const readyForAccountingSchema = z.object({
  view: z.literal("ready_for_accounting"),
  legalEntity: z.object({ id: z.string(), name: z.string() }),
  setup: z.object({
    status: z.enum(["not_started", "started"]),
    revision: z.number().int().nonnegative(),
    startedAt: z.string().nullable(),
  }),
  freshness: z.object({
    observedAt: z.string(),
    basis: z.literal("projection"),
  }),
  authorities: z.array(accountingAuthoritySchema),
  sources: z.array(accountingSourceSchema),
});

export type ReadyForAccounting = z.infer<typeof readyForAccountingSchema>;

export const accountingBlockSchema = z.enum([
  "legal_entity_missing",
  "multi_entity_not_ready",
]);

export type AccountingBlock = z.infer<typeof accountingBlockSchema>;

export const accountingDoorwayAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), doorway: readyForAccountingSchema }),
  z.object({ state: z.literal("blocked"), reason: accountingBlockSchema }),
]);

export type AccountingDoorwayAnswer = z.infer<
  typeof accountingDoorwayAnswerSchema
>;

export const accountingSetupStartedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  revision: z.number().int().positive(),
  startedAt: z.string(),
});

export type AccountingSetupStarted = z.infer<
  typeof accountingSetupStartedSchema
>;

export const POLICY_SOURCE = "posted_contributions";

export const POLICY_CONTRACT_VERSION = 1;

export const POLICY_ANSWERS = [
  "within_contribution_income",
  "separate_reduction_line",
] as const;

export const policyChoicesSchema = z.strictObject({
  refunds: z.enum(POLICY_ANSWERS),
  lostDisputes: z.enum(POLICY_ANSWERS),
  nativeBooks: nativeChoicesSchema.optional(),
});

export type PolicyChoices = z.infer<typeof policyChoicesSchema>;

export const POLICY_RULES_VERSIONS = [1, 2, 3, 4, 5, 6, 7] as const;

export const POLICY_EVENTS = [
  "gift_posted",
  "conditional_gift",
  "gift_held_as_agent",
  "refund",
  "refund_returned",
  "dispute_opened",
  "dispute_won",
  "dispute_called_off",
  "dispute_lost",
  "dispute_won_after_loss",
  "processor_cost",
  "processor_cost_returned",
  "payout_left",
  "payout_arrived",
  "payout_returned",
] as const;

export const POLICY_ACCOUNT_ROLES = [
  "processor_clearing",
  "contribution_income",
  "conditional_gift_liability",
  "agent_gift_liability",
  "refund",
  "processor_dispute_receivable",
  "dispute",
  "processor_fee",
  "dispute_fee",
  "payout_in_transit",
  "bank",
] as const;

export const POLICY_NOT_COVERED = [
  "open_dispute",
  "gift_correction",
  "gift_void",
  "gift_write_off",
  "conditional_gift",
  "gift_held_as_agent",
  "gift_toward_missionary",
  "gift_in_kind",
  "gift_outside_online_processor",
  "gift_in_other_currency",
  "gift_dated_before_the_books",
  "gift_dated_in_a_closed_period",
  "exchange_payment",
  "processor_fee",
  "dispute_fee",
  "payout",
] as const;

export const policyEntrySchema = z.union([
  z.object({
    debit: z.enum(POLICY_ACCOUNT_ROLES),
    credit: z.enum([...POLICY_ACCOUNT_ROLES, "not_covered_yet"]),
  }),
  z.object({
    undoes: z.enum([
      "refund",
      "dispute_opened",
      "dispute_lost",
      "processor_cost",
      "payout_left",
    ]),
  }),
]);

const policyRulesSchema = z.object({
  rulesVersion: z.literal(POLICY_RULES_VERSIONS),
  choices: policyChoicesSchema,
  events: z.array(
    z.object({ event: z.enum(POLICY_EVENTS), entry: policyEntrySchema }),
  ),
  notCovered: z.array(z.enum(POLICY_NOT_COVERED)),
  acceptance: z.string().min(1),
  contentSha256: z.string().length(64),
});

export type PolicyRules = z.infer<typeof policyRulesSchema>;

const policyVersionSchema = policyRulesSchema.extend({
  version: z.number().int().positive(),
  reason: z.string().nullable(),
  effectiveFrom: z.string(),
  confirmedByName: z.string().nullable(),
});

export type PolicyVersion = z.infer<typeof policyVersionSchema>;

const costFundSchema = z.object({
  fundId: z.string(),
  name: z.string(),
  usable: z.boolean(),
  holdsAddedFees: z.boolean(),
});

export type CostFund = z.infer<typeof costFundSchema>;

export const postingSetupSchema = z.object({
  legalEntityId: z.string(),
  version: z.number().int().nonnegative(),
  proposed: policyRulesSchema,
  versions: z.array(policyVersionSchema),
  costFunds: z.array(costFundSchema).default([]),
});

export type PostingSetup = z.infer<typeof postingSetupSchema>;

export const POLICY_CHANGED =
  "The rules changed since you opened this page. Check them again before you confirm.";

export const policyBlockSchema = z.enum([
  ...accountingBlockSchema.options,
  "setup_not_started",
]);

export type PolicyBlock = z.infer<typeof policyBlockSchema>;

export const BLOCKED: Record<AccountingBlock, string> = {
  legal_entity_missing:
    "Your organization has no legal entity yet, so accounting can’t start.",
  multi_entity_not_ready:
    "Accounting works with one legal entity for now. Setup for more than one isn’t available yet.",
};

export const POLICY_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you confirm these rules.",
};

export const postingSetupAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), setup: postingSetupSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type PostingSetupAnswer = z.infer<typeof postingSetupAnswerSchema>;

export const policyRefusalSchema = z.enum([
  "source_family_unknown",
  "source_family_not_covered",
  "contract_unsupported",
  "choices_malformed",
  "choice_unknown",
  "choice_missing",
  "choice_answer_unknown",
  "native_choices_not_asked",
  "books_not_covered",
  "cost_fund_missing",
  "cost_fund_not_usable",
  "acceptance_missing",
  "reason_missing",
  "reason_not_expected",
  "reason_too_long",
]);

export type PolicyRefusal = z.infer<typeof policyRefusalSchema>;

export const POLICY_REASON_LIMIT = 500;

export const policyConfirmedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  version: z.number().int().positive(),
  effectiveFrom: z.string(),
});

export type PolicyConfirmed = z.infer<typeof policyConfirmedSchema>;

export const BOOKS_STATES = ["not_managed", "external", "native"] as const;

export const BOOKS_REASON_LIMIT = 500;

export const bookHoldSchema = z.enum([
  "restore_check_due",
  "restore_check_failed",
]);

export type BookHold = z.infer<typeof bookHoldSchema>;

export const BOOKS_HELD: Record<BookHold, string> = {
  restore_check_due:
    "The database of these books was restored or moved. Nothing can be posted, closed or reopened until somebody has checked them. Go to “Check these books” at the top of the Accounting page.",
  restore_check_failed:
    "The check of these books after a restore or a move found something wrong. Nothing can be posted, closed or reopened until that is put right. Go to “Check these books” at the top of the Accounting page.",
};

export const BOOKS_YES_NO = ["none", "exist"] as const;

export const BOOKS_FIELD_OFFICES = [
  "none",
  "all_usd",
  "not_confirmed",
] as const;

export const booksAnswersSchema = z.strictObject({
  outsideBooks: z.enum(BOOKS_YES_NO),
  basis: z.enum(["accrual", "other"]),
  currency: z.enum(["usd", "other"]),
  foreignItems: z.enum(BOOKS_YES_NO),
  fieldOffices: z.enum(BOOKS_FIELD_OFFICES),
  fiscalYearFirstMonth: z.number().int().min(1).max(12),
  openingDate: z.iso.date(),
  chart: z.array(chartEntrySchema).max(CHART_LIMIT),
  openingPackage: openingPackageSchema.optional(),
});

export type BooksAnswers = z.infer<typeof booksAnswersSchema>;

export const booksRefusalSchema = z.enum([
  "answers_malformed",
  "existing_books",
  "basis_not_accrual",
  "currency_not_usd",
  "foreign_items",
  "field_office_not_confirmed",
  "opening_date_not_fiscal_year_start",
  "opening_date_not_offered",
  "chart_malformed",
  "chart_too_long",
  "account_number_invalid",
  "account_name_invalid",
  "account_number_taken",
  "role_needs_account",
  "role_has_account",
  "package_malformed",
  "package_too_long",
  "package_unfinished",
  "attestation_missing",
  "preparation_open",
  "native_books_started",
  "external_books_current",
  "books_change_scheduled",
  "opening_before_current_books",
  "earlier_activity",
  "preparation_out_of_date",
  "opening_date_not_reached",
  "gifts_since_opening",
  "gift_changes_unfinished",
  "gift_changes_since_opening",
  "second_person_needed",
  "opening_second_person_needed",
  "policy_not_confirmed",
  "policy_usd_not_confirmed",
  "cost_fund_missing",
  "cost_fund_not_usable",
  "books_not_usable_yet",
  "acceptance_missing",
  "reason_missing",
  "reason_too_long",
]);

export type BooksRefusal = z.infer<typeof booksRefusalSchema>;

export const BOOKS_REFUSED: Record<BooksRefusal, string> = {
  answers_malformed:
    "These answers can’t be used. Reload the page and try again.",
  existing_books:
    "This legal entity already has books, so its books in Asym must open with the closing balances of those books. Prepare opening balances instead.",
  basis_not_accrual:
    "Asym will keep books on the accrual basis only. Keep these books where they are.",
  currency_not_usd:
    "Asym will keep books in U.S. dollars only. Keep these books where they are.",
  foreign_items:
    "Asym can’t keep books for a legal entity that holds, owes or is owed money in another currency.",
  field_office_not_confirmed:
    "First confirm that every field office keeps its money in U.S. dollars only.",
  opening_date_not_fiscal_year_start:
    "Books must open on the first day of a fiscal year.",
  opening_date_not_offered:
    "Books can open only on the first day of this fiscal year or the next one.",
  chart_malformed:
    "These accounts can’t be used. Reload the page and try again.",
  chart_too_long: `Keep the chart to ${CHART_LIMIT} accounts or fewer.`,
  account_number_invalid:
    "An account number has 1 to 20 digits. You can put dots or hyphens between them.",
  account_name_invalid:
    "Every account needs a name of 120 characters or fewer.",
  account_number_taken: "Two accounts have the same number.",
  role_needs_account: "Something your books record has no account yet.",
  role_has_account:
    "Something your books keep in one account has more than one.",
  package_malformed:
    "These opening balances can’t be used. Reload the page and try again.",
  package_too_long: `An opening can have ${OPENING_LINE_LIMIT} lines at most.`,
  package_unfinished: "The opening balances aren’t finished yet.",
  attestation_missing: "Tick the box to confirm this.",
  preparation_open:
    "These books are already being prepared. Finish or abandon that first.",
  native_books_started: "Asym already keeps these books.",
  external_books_current:
    "This legal entity’s books are kept in other accounting software, so its books in Asym must open with the closing balances of those books. Prepare opening balances instead.",
  books_change_scheduled:
    "Another change of these books is already planned. Books in Asym can be prepared once its first day has come.",
  opening_before_current_books:
    "These books must open after the first day of the books they follow. Choose a later opening date.",
  earlier_activity:
    "Asym already holds gifts or earlier books for this legal entity, so its books can’t open at zero. They need opening balances, worked out from your records.",
  preparation_out_of_date:
    "What Asym asks has changed since this was prepared. Abandon it and prepare the books again.",
  opening_date_not_reached: "The opening date hasn’t come yet.",
  gifts_since_opening:
    "Asym holds gifts dated on or after the opening date. It can’t open these books until it can add those gifts to them.",
  gift_changes_unfinished:
    "A refund or a dispute isn’t finished: the payment provider is still working on it, or Asym hasn’t recorded it yet. These books can open once that is done. If Asym found a difference with the provider, someone with the right to use provider actions can settle it under “Review parked payments” in Contributions. Asym can’t settle anything else by hand yet.",
  gift_changes_since_opening:
    "A gift from before the opening date was refunded, disputed or changed on or after that date. Asym can’t open these books until it can add such changes to them.",
  second_person_needed:
    "Your organization asks for two people. Someone other than the person who prepared these books must approve them.",
  opening_second_person_needed:
    "Your organization asks for two people. Anyone who worked on these opening balances, or on earlier ones they were taken from, can’t approve them. Someone else with the right to approve must. An administrator can give that right to another person.",
  policy_not_confirmed:
    "Confirm the rules for your books first, under “How your books record gifts”.",
  policy_usd_not_confirmed:
    "First confirm in the rules that every operation works in U.S. dollars only.",
  cost_fund_missing:
    "Say first which fund pays what your payment processor charges, under “How your books record gifts”.",
  cost_fund_not_usable:
    "The fund that pays what your payment processor charges can’t do that any more: it’s closed, it has a donor purpose, or it’s for a missionary, a project or a campaign. Choose another one under “How your books record gifts”.",
  books_not_usable_yet:
    "Asym can prepare these books now, but it can’t start them yet. It still has to be able to record entries, close periods and give you reports.",
  acceptance_missing: "Tick the box to approve the opening.",
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${BOOKS_REASON_LIMIT} characters or fewer.`,
};

export const BOOKS_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you prepare any books.",
};

export const BOOKS_CHANGED =
  "These books changed since you opened this page. Check them again before you continue.";

export const BOOKS_OVERTAKEN =
  "Somebody else changed these books first, so your request wasn’t used. Check what they say now.";

export const booksActivitySchema = z.enum([
  "gifts",
  "field_accounts",
  "releases",
  "books",
]);

const booksPreparationSchema = z.object({
  preparation: z.number().int().positive(),
  path: z.enum(["from_nothing", "opening_package"]),
  attested: z.boolean(),
  answers: booksAnswersSchema.omit({ openingPackage: true }),
  attestation: z.string().min(1),
  acceptance: z.string().min(1),
  contentSha256: z.string().length(64),
  attestedAt: z.string(),
  attestedByName: z.string().nullable(),
  waitingFor: z.array(booksRefusalSchema),
  decision: z
    .object({
      outcome: z.enum(["approved", "abandoned"]),
      reason: z.string(),
      decidedAt: z.string(),
      decidedByName: z.string().nullable(),
    })
    .nullable(),
});

export type BooksPreparation = z.infer<typeof booksPreparationSchema>;

const attestationSchema = z.object({
  text: z.string().min(1),
  sha256: z.string().length(64),
});

export const accountingBooksSchema = z.object({
  legalEntityId: z.string(),
  state: z.enum(BOOKS_STATES),
  kind: z.enum(["quickbooks_online", "xero", "core_ledger"]).nullable(),
  effectiveFrom: z.string().nullable(),
  today: z.iso.date(),
  earlierActivity: z.array(booksActivitySchema),
  refusal: booksRefusalSchema.nullable(),
  canStart: z.boolean(),
  attestation: attestationSchema,
  packageAttestations: z.object({
    none: attestationSchema,
    exist: attestationSchema,
  }),
  preparations: z.array(booksPreparationSchema),
});

export type AccountingBooks = z.infer<typeof accountingBooksSchema>;

export const accountingBooksAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), books: accountingBooksSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type AccountingBooksAnswer = z.infer<typeof accountingBooksAnswerSchema>;

export const booksChangedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  preparation: z.number().int().positive(),
});

export type BooksChanged = z.infer<typeof booksChangedSchema>;
