import { z } from "zod";

import {
  BLOCKED,
  BOOKS_HELD,
  BOOKS_REASON_LIMIT,
  BOOKS_STATES,
  bookHoldSchema,
  policyBlockSchema,
} from "./answer";
import type { PolicyBlock } from "./answer";
import { REFUND_EVENTS, refundDatesSchema } from "./corrections-answer";
import { activityRegionSchema, expenseFunctionSchema } from "./expense-answers";
import { NAMED_WORDS_LIMIT, namedFactSchema } from "./named-facts";
import { ACCOUNT_ROLES, nativeChoicesSchema } from "./native-choices";
import { COST_EVENTS, costOfEntrySchema } from "./processor-costs";
import { BOOKED_PAYOUT_EVENTS, payoutOfEntrySchema } from "./processor-payouts";
import { MONEY_EVENTS, moneyOfEntrySchema } from "./settle-money-facts";
import { restrictionKeySchema } from "./terms-answer";

export const ENTRY_KINDS = ["ordinary", "adjusting", "reconciling"] as const;

export type EntryKind = (typeof ENTRY_KINDS)[number];

export const ENTRY_LINE_LIMIT = 200;

export const ENTRY_CENTS_LIMIT = 9_999_999_999_999;

export const ENTRY_REFERENCE_LIMIT = 100;

export const donorRestrictionSchema = z.enum([
  "with_donor_restrictions",
  "without_donor_restrictions",
  "not_applicable",
]);

export type DonorRestriction = z.infer<typeof donorRestrictionSchema>;

export {
  ACTIVITY_REGIONS,
  EXPENSE_FUNCTIONS,
  activityRegionSchema,
  expenseFunctionSchema,
} from "./expense-answers";

export type { ActivityRegion, ExpenseFunction } from "./expense-answers";

const activityLocationSchema =
  nativeChoicesSchema.shape.foreign_activity_location;

export type ActivityLocation = z.infer<typeof activityLocationSchema>;

const askedCents = z
  .number()
  .int()
  .positive()
  .max(ENTRY_CENTS_LIMIT)
  .nullable();

const askedLineSchema = z
  .strictObject({
    accountId: z.guid(),
    fundId: z.guid(),
    debitCents: askedCents,
    creditCents: askedCents,
    donorRestriction: donorRestrictionSchema.nullable(),
    restrictionKey: restrictionKeySchema.nullable().default(null),
    expenseFunction: expenseFunctionSchema.nullable(),
    activityRegion: activityRegionSchema.nullable(),
  })
  .refine(
    ({ debitCents, creditCents }) =>
      (debitCents === null) !== (creditCents === null),
  );

export type AskedLine = z.infer<typeof askedLineSchema>;

const askedWords = {
  entryDate: z.iso.date(),
  entryKind: z.enum(ENTRY_KINDS),
  reason: z.string(),
  reference: z.string().nullable(),
};

const askedLines = z.array(askedLineSchema).max(ENTRY_LINE_LIMIT);

export const askedEntrySchema = z.discriminatedUnion("correction", [
  z.strictObject({
    ...askedWords,
    correction: z.null(),
    separate: z.array(z.guid()).min(1).optional(),
    lines: askedLines,
  }),
  z.strictObject({
    ...askedWords,
    correction: z.literal("adjustment"),
    correctsEntryId: z.guid(),
    lines: askedLines,
  }),
  z.strictObject({
    ...askedWords,
    correction: z.literal("reversal"),
    correctsEntryId: z.guid(),
  }),
]);

export type AskedEntry = z.infer<typeof askedEntrySchema>;

export const correctionSchema = z.enum(["reversal", "adjustment"]);

export type Correction = z.infer<typeof correctionSchema>;

const cents = z.number().int().nonnegative();

export const ENTRY_ORIGINS = [
  "by_hand",
  "opening",
  "source_fact",
  "restriction_release",
  "fund_transfer",
] as const;

export type EntryOrigin = (typeof ENTRY_ORIGINS)[number];

const releasedGift = z.strictObject({
  contributionId: z.string().nullable(),
  releaseId: z.string(),
  releaseSequence: z.number().int().positive(),
});

const entrySource = z
  .object({
    event: z.enum([
      "gift_posted",
      ...REFUND_EVENTS,
      ...COST_EVENTS,
      ...BOOKED_PAYOUT_EVENTS,
      ...MONEY_EVENTS,
    ]),
    ...releasedGift.shape,
    giftEntryId: z.string().nullable(),
    returnsEntryId: z.string().nullable(),
    cost: costOfEntrySchema.nullable().default(null),
    payout: payoutOfEntrySchema.nullable().default(null),
    money: moneyOfEntrySchema.nullable().default(null),
    dates: refundDatesSchema.nullable(),
    dispute: z
      .object({ disputed: cents, ofTheGift: cents, aboveTheGift: cents })
      .nullable()
      .default(null),
  })
  .refine(
    ({ event, money }) =>
      MONEY_EVENTS.some((kind) => kind === event) === (money !== null),
  )
  .or(
    releasedGift.transform((gift) => ({
      ...gift,
      event: "gift_posted" as const,
      giftEntryId: null,
      returnsEntryId: null,
      cost: null,
      payout: null,
      money: null,
      dates: null,
      dispute: null,
    })),
  );

const entryWords = {
  entryId: z.string(),
  entryDate: z.iso.date(),
  entryKind: z.enum([...ENTRY_KINDS, "release"]),
  origin: z.enum(ENTRY_ORIGINS),
  amountCents: cents,
  reason: z.string().nullable(),
  reference: z.string().nullable(),
  correction: correctionSchema.nullable(),
  correctsEntryId: z.string().nullable(),
  source: entrySource.nullable(),
  postedAt: z.string(),
  postedByName: z.string().nullable(),
};

const listedEntrySchema = z.object({
  ...entryWords,
  correctedByEntryId: z.string().nullable(),
  expenses: z.array(
    z.object({
      expenseFunction: expenseFunctionSchema,
      activityRegion: activityRegionSchema,
    }),
  ),
});

export type ListedEntry = z.infer<typeof listedEntrySchema>;

const shownLineSchema = z.object({
  ordinal: z.number().int().positive(),
  accountNumber: z.string().nullable(),
  accountName: z.string().nullable(),
  fundId: z.string().nullable().default(null),
  fundName: z.string().nullable(),
  towardMissionary: z.boolean(),
  donorRestriction: donorRestrictionSchema.nullable(),
  restrictionKey: restrictionKeySchema.nullable().default(null),
  evidence: z
    .object({
      entryId: z.string().nullable(),
      entryDate: z.iso.date().nullable(),
      day: z.iso.date().nullable(),
    })
    .nullable()
    .default(null),
  expenseFunction: expenseFunctionSchema.nullable(),
  activityRegion: activityRegionSchema.nullable(),
  debitCents: cents.nullable(),
  creditCents: cents.nullable(),
});

export type ShownLine = z.infer<typeof shownLineSchema>;

const fundTotalSchema = z.object({
  fundId: z.string(),
  fundName: z.string().nullable(),
  debitCents: cents,
  creditCents: cents,
});

export type FundTotal = z.infer<typeof fundTotalSchema>;

const shownLines = {
  lines: z.array(shownLineSchema),
  funds: z.array(fundTotalSchema),
};

export const entryDetailSchema = z.object({
  journalImport: z
    .object({
      source: z.string(),
      version: z.number().int().positive(),
      importedAt: z.iso.datetime({ offset: true }),
      importedByName: z.string().nullable(),
    })
    .optional(),
  named: namedFactSchema.optional(),
  ...entryWords,
  ...shownLines,
  loanId: z.guid().optional(),
  legalEntityId: z.string(),
  correctedBy: z
    .object({ entryId: z.string(), correction: correctionSchema })
    .nullable(),
  contentSha256: z.string().length(64),
});

export type EntryDetail = z.infer<typeof entryDetailSchema>;

export const accountingEntriesSchema = z.object({
  legalEntityId: z.string(),
  state: z.enum(BOOKS_STATES),
  today: z.iso.date(),
  activityLocation: activityLocationSchema,
  rolesByHand: z.array(
    z.object({
      accountRole: z.enum(ACCOUNT_ROLES),
      donorRestrictions: z.array(donorRestrictionSchema),
    }),
  ),
  entries: z.array(listedEntrySchema),
  more: z.boolean(),
});

export type AccountingEntries = z.infer<typeof accountingEntriesSchema>;

const blockedSchema = z.object({
  state: z.literal("blocked"),
  reason: policyBlockSchema,
});

export const accountingEntriesAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), entries: accountingEntriesSchema }),
  blockedSchema,
]);

export type AccountingEntriesAnswer = z.infer<
  typeof accountingEntriesAnswerSchema
>;

export const entryDetailAnswerSchema = z.object({ entry: entryDetailSchema });

export type EntryDetailAnswer = z.infer<typeof entryDetailAnswerSchema>;

export const entryRefusalSchema = z.enum([
  "books_not_started",
  ...bookHoldSchema.options,
  "reason_missing",
  "reason_too_long",
  "reason_malformed",
  "reference_too_long",
  "reference_malformed",
  "date_in_future",
  "before_opening",
  "period_soft_closed",
  "period_hard_closed",
  "permission_needed",
  "release_waits",
  "lines_missing",
  "fund_unbalanced",
  "account_unknown",
  "account_needed",
  "account_retired",
  "control_account",
  "net_assets_account",
  "gift_account",
  "processor_account",
  "fund_loan_account",
  "restriction_release_account",
  "fund_transfer_account",
  "policy_not_confirmed",
  "policy_choice_not_decided",
  "fund_unknown",
  "restriction_needed",
  "expense_function_needed",
  "activity_region_needed",
  "expense_answers_not_taken",
  "activity_rule_not_decided",
  "second_person_needed",
  "entry_unknown",
  "entry_already_corrected",
  "entry_replaced",
  "same_by_hand",
  "separate_changed",
  "entry_from_source",
  "entry_is_opening",
  "reversal_before_original",
  "entry_is_release",
  "not_a_release_account",
  "entry_is_transfer",
  "not_a_transfer_account",
  "loans_not_allowed",
  "loans_not_decided",
  "loan_needs_decider",
  "loan_fund_closed",
  "loan_unknown",
  "loan_already_undone",
  "loan_before_start",
  "loan_already_repaid",
  "loan_too_much",
  "loan_release_needed",
  "loan_opening_short",
  "loan_opening_unknown",
  "fund_share_short",
  "fund_money_restricted",
  "fund_terms_differ",
  "terms_not_compared",
  "terms_need_decider",
  "transfer_again",
  "missionary_money_stays",
  "fund_takes_no_restricted_money",
  "restriction_not_named",
  "restriction_unknown",
  "restriction_short",
  "restriction_moved_by_hand",
  "terms_do_not_restrict",
  "end_not_decided",
  "restriction_never_ends",
  "end_not_reached",
  "evidence_unknown",
  "evidence_does_not_fit",
  "service_day_missing",
  "evidence_after_release",
  "evidence_set_aside",
  "evidence_used_up",
  "expense_before_gift",
  "earlier_expense_not_decided",
  "other_restriction_ends_first",
  "balance_is_reconciled",
  "gift_unknown",
  "nothing_stands",
  "more_than_stands",
  "before_the_gift",
  "terms_known",
  "gift_already_booked",
  "gift_has_release",
  "gift_before_opening",
  "gift_void",
  "gift_in_other_currency",
  "gift_fund_not_settled",
  "agent_choice_not_decided",
  "preference_choice_not_decided",
  "fund_terms_missing",
  "gift_in_kind_beside_money",
  "fee_above_gifts",
  "fee_fund_unavailable",
  "account_does_not_fit",
  "fee_account_does_not_fit",
  "given_missing",
  "given_too_long",
  "given_malformed",
  "valued_missing",
  "valued_too_long",
  "valued_malformed",
  "file_unknown",
  "evidence_missing",
  "released_since",
  "income_used_since",
  "gift_moved_since",
  "entry_undone_for_good",
  "entry_is_named",
]);

export type EntryRefusal = z.infer<typeof entryRefusalSchema>;

export const ENTRY_REFUSED: Record<EntryRefusal, string> = {
  ...BOOKS_HELD,
  books_not_started: "Asym doesn’t keep the books of this legal entity.",
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${BOOKS_REASON_LIMIT} characters or fewer.`,
  reason_malformed: "Write the reason on one line, in plain text.",
  reference_too_long: `Keep the reference to ${ENTRY_REFERENCE_LIMIT} characters or fewer.`,
  reference_malformed: "Write the reference on one line, in plain text.",
  date_in_future: "The date hasn’t come yet. Use today or an earlier day.",
  before_opening: "The date is before these books opened.",
  period_soft_closed:
    "This month is soft closed. It only takes adjusting and reconciling entries.",
  period_hard_closed:
    "This month is hard closed and takes nothing more. Use a later date.",
  permission_needed:
    "This month is soft closed. You need the right to adjust closed months to post in it.",
  release_waits: "This month is soft closed, so this release has to wait.",
  lines_missing: "Add the lines of this entry.",
  fund_unbalanced: "Debits and credits must be equal within this fund.",
  account_unknown: "Choose an account from the chart of these books.",
  account_needed: "Your books have no account for this yet. Add one first.",
  account_retired:
    "This account is retired. It only takes what brings its balance in this fund to zero, and for an expense, with the same purpose and place. If a shared cost from one month was taken back in a later one, reverse the later entry in its own month, divide the cost in the first month, and then enter the refund again.",
  control_account:
    "This account only takes bills and card charges from their own records. Choose another one.",
  net_assets_account:
    "Only the opening of the books changes net assets. Choose another account.",
  gift_account:
    "This account only takes gifts. Gifts that came in through Asym are recorded in Contributions. Under Entries, use “Record a gift in kind” or “Record gifts from another system” for those. If a condition was met or you passed money on, open the entry of that gift.",
  processor_account:
    "This account only takes what the payment processor reports. Choose another one.",
  fund_loan_account:
    "A loan between funds has its own record. Choose another account.",
  restriction_release_account:
    "A release from a donor’s restriction has its own record. Choose another account.",
  fund_transfer_account:
    "A move between funds has its own form, “Move money between funds”. Choose another account here.",
  policy_not_confirmed: "Confirm the rules for your books first.",
  policy_choice_not_decided:
    "This needs a rule your organization hasn’t decided yet.",
  fund_unknown: "Choose one of the funds of this legal entity.",
  restriction_needed: "Say whether this income has donor restrictions or not.",
  expense_function_needed: "Say what this expense was for.",
  activity_region_needed: "Say where the activity was.",
  expense_answers_not_taken:
    "Only an expense says what it was for and where. Leave both out for this account.",
  activity_rule_not_decided:
    "Your organization hasn’t decided which place counts for activity abroad. Confirm that rule for your books first.",
  second_person_needed:
    "Your organization asks for two people here. Asym can’t yet pass an entry to a second person, so this one can’t be posted.",
  entry_unknown: "This entry isn’t in these books.",
  same_by_hand:
    "The same day, accounts, funds and amounts are already in the books. If this is a separate event, say so below.",
  separate_changed:
    "The earlier entry changed. Go back and check this entry again.",
  entry_replaced: "An entry with the same day and amounts is in the books.",
  entry_already_corrected:
    "This entry was already corrected. Correct the newest entry instead.",
  entry_from_source:
    "This entry comes from a record elsewhere in Asym, such as a gift in Contributions, so you can’t correct it here. A refund and a dispute get entries of their own, under “Refunds and disputes”, and so does a fee of the payment processor, under “Processing fees”, and each step of a payout, under “Payouts to your bank”. These books don’t record corrections of a gift yet.",
  entry_is_opening:
    "This entry opened the books. Asym can’t correct an opening yet.",
  reversal_before_original:
    "A reversal can’t have an earlier date than the entry it reverses.",
  entry_is_release:
    "A release from a restriction can only be reversed as it is. Then release the right amount.",
  entry_is_transfer:
    "A move between funds can only be reversed as it is. Then move the right amount.",
  not_a_transfer_account:
    "Money moves between funds on one bank account. This account can’t be part of it.",
  loans_not_allowed: "Your organization doesn’t allow loans between funds.",
  loans_not_decided:
    "Choose whether funds may lend to one another in the rules for your books first.",
  loan_needs_decider:
    "Ask someone who can confirm the rules for your books to authorize this loan.",
  loan_fund_closed:
    "Only open funds can make a new loan. Closed funds can still pay back or receive a payment.",
  loan_unknown:
    "Choose a loan between these two funds and pay the fund that lent the money.",
  loan_already_undone:
    "A reversal of a loan or repayment can’t be reversed. Make a new move instead.",
  loan_before_start: "Choose the day the loan began or a later day.",
  loan_already_repaid: "Reverse the repayments before reversing the loan.",
  loan_too_much:
    "That’s more than this fund owes on this day or a later one. Check the repayments and reduce the amount.",
  loan_release_needed:
    "Release the borrower’s expenses that met a donor restriction under Donor restrictions, then try the repayment again.",
  loan_opening_short:
    "The opening has less left to pair for one of these funds. Check the amounts and try again.",
  loan_opening_unknown: "Choose the current opening of these books.",
  fund_share_short:
    "This fund doesn’t have that much of its own in this bank account on this date, or wouldn’t on a later one. Choose a smaller amount or a different account.",
  fund_money_restricted:
    "This fund can’t spare that much cash on this day or a later one. Check donor restrictions, conditions and money held for others. A new loan or permanent move must also leave enough to repay other funds.",
  fund_terms_differ:
    "No donor terms of the other fund restrict money that ends in the same way and on the same day, so this money can’t go there. Decide its terms under Donor terms first, or choose another fund.",
  terms_not_compared:
    "Compare what the donors of both funds asked for, and confirm that it’s the same.",
  terms_need_decider:
    "Only someone who may decide donor terms can say that two funds ask for the same. Ask them to make this move.",
  transfer_again:
    "This would take restricted money to another fund again. Make a new move instead, so that someone compares what the donors of both funds asked for.",
  missionary_money_stays:
    "This money was given toward missionaries, and your books don’t say which of them. It can’t move to another fund here yet.",
  fund_takes_no_restricted_money:
    "This fund holds what donors pay in fees, so it takes no restricted money.",
  not_a_release_account:
    "A release only moves money out of a donor’s restriction. This account can’t be part of it.",
  restriction_not_named: "Say which donor restriction this money belongs to.",
  restriction_unknown:
    "This fund has no such donor restriction. Choose one that the page shows.",
  restriction_short:
    "This restriction doesn’t hold that much on this date, or wouldn’t on a later one.",
  restriction_moved_by_hand:
    "An entry by hand can’t turn income under this restriction into other income of the same fund, or use it to lower an expense there. If the restriction has ended, release it under Donor restrictions. If it is a loss, enter the loss on its own. If this money paid for the expense, leave the expense as it is and release the money for it. If the money is to be kept for good, reverse the expense and enter the cost as a loss on its own. If an entry by hand booked it wrongly, post a correction of that entry, up to its amount.",
  terms_do_not_restrict:
    "Your organization decided that these donor terms don’t restrict the gift, so there’s no restriction to release or to move.",
  end_not_decided:
    "Nobody has decided how this restriction ends. Decide that under Donor terms first.",
  restriction_never_ends:
    "This money is to be kept for good, so it can’t be released.",
  end_not_reached:
    "The last day of this restriction hasn’t passed on this date. Use a later one.",
  evidence_unknown:
    "This expense isn’t in these books, or it was reversed. Choose another one.",
  evidence_does_not_fit:
    "This doesn’t show that the restriction has ended. Choose what its terms ask for.",
  service_day_missing: "Give the day this was placed in service.",
  evidence_after_release:
    "The release can’t have an earlier date than what it rests on.",
  evidence_set_aside:
    "Someone set this expense aside, so it can’t be used here. Take that back first if it was wrong.",
  evidence_used_up:
    "There isn’t that much left of this expense on this date, or wouldn’t be on a later one. Other releases or a correction took the rest, and the lines of one entry share what is left.",
  expense_before_gift:
    "This expense is from before the money came in, and your organization’s rules don’t let such an expense release it.",
  earlier_expense_not_decided:
    "This expense is from before the money came in. Your organization hasn’t decided yet whether such an expense can release it.",
  other_restriction_ends_first:
    "Another restriction that this expense fits ends sooner. Release that one first, or say why you chose this one.",
  balance_is_reconciled:
    "A finished reconciliation covers this date, so nothing can change the balance of its bank account. Reopen that reconciliation first, or use a later date.",
  gift_unknown:
    "This gift isn’t in these books. Reload the page and choose it again.",
  nothing_stands:
    "Nothing of this gift is waiting anymore. Someone may have recorded it already, or the donor got the money back.",
  more_than_stands: "That’s more than what is still waiting for this gift.",
  before_the_gift:
    "The gift came later than this date. Use the day of the gift or a later one.",
  terms_known:
    "Your organization already decided the donor terms of this gift, so leave out the answer about restrictions.",
  gift_already_booked: "This gift already has an entry in these books.",
  gift_has_release:
    "This gift came in through Asym, so a release brings it into these books, not an entry by hand.",
  gift_before_opening:
    "This gift is from before these books opened, so the opening balances already include it.",
  gift_void:
    "This gift was voided or written off, or it was only a test, so there’s nothing to record.",
  gift_in_other_currency:
    "This gift is in another currency. Asym can’t record it in these books yet.",
  gift_fund_not_settled:
    "This gift is toward a missionary, and these books don’t know which fund that goes to yet. Your team settles that under “Funds for your missionaries”.",
  agent_choice_not_decided:
    "This gift is held for someone else, and your organization hasn’t decided yet how to record such gifts. Your team decides this under “How your books record gifts”.",
  preference_choice_not_decided:
    "This gift is toward a missionary, and your organization hasn’t decided yet how to record such gifts. Your team decides this under “How your books record gifts”.",
  fund_terms_missing:
    "Nobody has decided yet how your books treat the gifts to this fund.",
  gift_in_kind_beside_money:
    "A gift in kind can’t be in one entry with gifts of money or with a fee. Record it on its own.",
  fee_above_gifts: "The fee is more than the gifts you chose.",
  fee_fund_unavailable:
    "Choose an open fund without restrictions that isn’t holding these gifts for someone else. If there isn’t one, open a fund without restrictions first.",
  account_does_not_fit:
    "This account doesn’t fit here. Choose one that the form offers.",
  fee_account_does_not_fit: "Choose an expense account for the fee.",
  given_missing: "Say what was given.",
  given_too_long: `Keep what was given to ${NAMED_WORDS_LIMIT} characters or fewer.`,
  given_malformed: "Write what was given on one line, in plain text.",
  valued_missing: "Say how you found its value.",
  valued_too_long: `Keep how you found its value to ${NAMED_WORDS_LIMIT} characters or fewer.`,
  valued_malformed: "Write how you found its value on one line, in plain text.",
  file_unknown: "This file isn’t there anymore. Add it again.",
  evidence_missing: "Add a file, or a reference to what shows this.",
  released_since:
    "A release has used this income since. Reverse that release first.",
  income_used_since:
    "A refund or a lost dispute has used part of this income since, so it can’t go back unless that money comes back first.",
  gift_moved_since:
    "Another entry about this gift came after this one. Reverse that entry first.",
  entry_undone_for_good:
    "This took an entry about a gift back, so it can’t be reversed itself. Record the gift again, and Asym checks it as it is now.",
  entry_is_named:
    "This entry names a gift, so it can only be reversed as it is. Then record it again the right way.",
};

const reconciledSchema = z.object({
  bankAccount: z.string(),
  endDate: z.iso.date(),
});

const DAY = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeZone: "UTC",
});

export const balanceIsReconciled = ({
  bankAccount,
  endDate,
}: z.infer<typeof reconciledSchema>) =>
  `“${bankAccount}” is reconciled to ${DAY.format(new Date(`${endDate}T00:00:00Z`))}, so nothing dated on or before that day can change its balance. Reopen that reconciliation first, or use a later date.`;

export const ENTRY_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you post any entries.",
};

export const ENTRY_CHANGED =
  "Something this entry rests on changed after you checked it, so it wasn’t posted. Check it again.";

export const foundRefusalSchema = z.object({
  reason: entryRefusalSchema,
  line: z.number().int().positive().nullable(),
  fundId: z.string().nullable(),
  entryId: z.string().nullable(),
  amountCents: cents.nullable().default(null),
  reconciled: reconciledSchema.nullable().default(null),
  imported: z.boolean().optional(),
  reference: z.string().optional(),
  match: z.enum(["amounts", "payment", "reference"]).optional(),
});

export type FoundRefusal = z.infer<typeof foundRefusalSchema>;

export const entryPreviewSchema = z.object({
  ...shownLines,
  restrictedAmountCents: cents.nullable().optional(),
  previewSha256: z.string().length(64).nullable(),
  amountCents: cents.nullable(),
  refusals: z.array(foundRefusalSchema),
});

export type EntryPreview = z.infer<typeof entryPreviewSchema>;

export const entryPreviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), preview: entryPreviewSchema }),
  blockedSchema,
]);

export type EntryPreviewAnswer = z.infer<typeof entryPreviewAnswerSchema>;

export const entryPostedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  entryId: z.string(),
});

export type EntryPosted = z.infer<typeof entryPostedSchema>;
