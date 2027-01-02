import { z } from "zod";

import {
  BLOCKED,
  BOOKS_HELD,
  bookHoldSchema,
  policyBlockSchema,
} from "./answer";
import { ENTRY_REFERENCE_LIMIT } from "./entries-answer";

export const RECONCILIATION_CENTS_LIMIT = 99_999_999_999_999;

export const OPENING_ITEMS_LIMIT = 500;

export const MATCHES_LIMIT = 200;

export const MATCH_MEMBERS_LIMIT = 1000;

export const RECONCILIATION_REASON_LIMIT = 500;

export const RECONCILIATION_PAGE = 50;

export const NEAR_DAYS = 7;

const cents = z.number().int();

const count = z.number().int().nonnegative();

export const reconciliationBlockSchema = z.enum([
  ...policyBlockSchema.options,
  "books_not_started",
]);

export type ReconciliationBlock = z.infer<typeof reconciliationBlockSchema>;

export const RECONCILIATION_BLOCKED: Record<ReconciliationBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup first.",
  books_not_started:
    "This page is for books you keep in Asym. Your books haven’t started here.",
};

const blocked = z.object({
  state: z.literal("blocked"),
  reason: reconciliationBlockSchema,
});

const reconciliationStateSchema = z.enum(["working", "finished", "dropped"]);

export const reconciliationsSchema = z.object({
  legalEntityId: z.string(),
  today: z.iso.date(),
  openingDate: z.iso.date(),
  hasOpening: z.boolean(),
  mayWork: z.boolean(),
  twoPeople: z.boolean(),
  twoPeopleOverCents: cents.nullable(),
  ledgerAccounts: z.array(
    z.object({
      accountId: z.string(),
      number: z.string().nullable(),
      name: z.string(),
      isRetired: z.boolean(),
      hasLines: z.boolean().optional(),
      openingBookCents: cents,
    }),
  ),
  bankAccounts: z.array(
    z.object({
      bankAccountId: z.string(),
      label: z.string(),
      last4: z.string().nullable(),
      currency: z.string(),
      linkRevision: count,
      accountId: z.string().nullable(),
      reconciliations: z.array(
        z.object({
          reconciliationId: z.string(),
          number: z.number().int().positive(),
          endDate: z.iso.date(),
          closingCents: cents,
          state: reconciliationStateSchema,
          evidenceChanged: z.boolean(),
          evidenceAccepted: z.boolean().optional(),
          earlierChangedTo: z.iso.date().nullable(),
          changedAt: z.string(),
          changedByName: z.string().nullable(),
        }),
      ),
    }),
  ),
});

export type Reconciliations = z.infer<typeof reconciliationsSchema>;

export type ReconcilableAccount = Reconciliations["bankAccounts"][number];

const finishRefusals = [
  "second_person_needed",
  "earlier_not_finished",
  "earlier_changed",
  "account_not_bank",
  "opening_unexplained",
  "opening_item_not_entered",
  "evidence_changed",
  "bank_off",
  "rows_open",
  "books_off",
] as const;

const finishRefusalSchema = z.enum(finishRefusals);

export type FinishRefusal = z.infer<typeof finishRefusalSchema>;

export const reconciliationFiguresSchema = z.object({
  startsOn: z.iso.date(),
  endDate: z.iso.date(),
  beforeCents: cents,
  closingCents: cents,
  hasOpening: z.boolean(),
  openingBookCents: cents,
  openingItemsCents: cents,
  openingOffCents: cents,
  rows: count,
  rowsCents: cents,
  rowsInCents: cents,
  rowsOutCents: cents,
  rowsOpen: count,
  rowsOpenCents: cents,
  rowsPending: count,
  matchesBroken: count,
  bankOffCents: cents,
  clearedCents: cents,
  booksOffCents: cents,
  linesOpen: count,
  linesOpenInCents: cents,
  linesOpenOutCents: cents,
  bookCents: cents,
  funds: z.array(
    z.object({
      fundId: z.string(),
      fundName: z.string().nullable(),
      amountCents: cents,
    }),
  ),
  refusals: z.array(finishRefusalSchema),
});

export type ReconciliationFigures = z.infer<typeof reconciliationFiguresSchema>;

const missingFromSchema = z.enum(["bank", "books"]).nullable();

export type MissingFrom = z.infer<typeof missingFromSchema>;

const openingItemSchema = z.object({
  openItemId: z.string(),
  date: z.iso.date(),
  reference: z.string(),
  amountCents: cents,
  missingFrom: missingFromSchema.default(null),
});

export type OpeningItem = z.infer<typeof openingItemSchema>;

const proposalSchema = z.object({
  observationId: z.string(),
  entryId: z.string().nullable(),
  ordinal: z.number().int().positive().nullable(),
  openItemId: z.string().nullable(),
  amountCents: cents,
  bankDate: z.iso.date(),
  bookDate: z.iso.date(),
  sameReference: z.boolean(),
  bankText: z.string().nullable(),
  bankReference: z.string().nullable(),
  bookText: z.string().nullable(),
  bookReference: z.string().nullable(),
});

export type MatchProposal = z.infer<typeof proposalSchema>;

export const reconciliationSchema = z.object({
  legalEntityId: z.string(),
  reconciliationId: z.string(),
  bankAccountId: z.string(),
  bankLabel: z.string(),
  bankLast4: z.string().nullable(),
  accountId: z.string(),
  accountNumber: z.string().nullable(),
  accountName: z.string(),
  today: z.iso.date(),
  mayWork: z.boolean(),
  number: z.number().int().positive(),
  state: reconciliationStateSchema,
  revision: z.number().int().positive(),
  changedAt: z.string(),
  changedByName: z.string().nullable(),
  canReopen: z.boolean(),
  earlierChangedTo: z.iso.date().nullable(),
  earlierChangedState: z.enum(["finished", "working"]).nullable(),
  matchToTakeApart: z
    .object({
      reconciliationId: z.string(),
      endDate: z.iso.date(),
      state: z.enum(["finished", "working"]),
    })
    .nullable(),
  brokenMatches: z.array(z.string()),
  figures: reconciliationFiguresSchema,
  openingList: z.array(openingItemSchema),
  events: z.array(
    z.object({
      sequence: z.number().int().positive(),
      event: z.enum(["finished", "reopened"]),
      reason: z.string(),
      recordedAt: z.string(),
      recordedByName: z.string().nullable(),
    }),
  ),
  evidenceChanges: z.array(
    z.object({
      observationId: z.string(),
      change: z.enum(["gone", "added"]),
      date: z.iso.date(),
      amountCents: cents,
      description: z.string().nullable(),
    }),
  ),
  proposals: z.object({
    total: count,
    shown: z.array(proposalSchema),
    pendingNear: z.boolean(),
  }),
});

export type Reconciliation = z.infer<typeof reconciliationSchema>;

export const bankSideSchema = z.object({
  observationId: z.string(),
  date: z.iso.date(),
  amountCents: cents,
  description: z.string().nullable(),
  reference: z.string().nullable(),
  counts: z.boolean(),
  isPending: z.boolean(),
  matchId: z.string().nullable(),
  lineAfter: z.iso.date().nullable(),
});

export type BankSide = z.infer<typeof bankSideSchema>;

export const bookSideSchema = z.object({
  entryId: z.string().nullable(),
  ordinal: z.number().int().positive().nullable(),
  openItemId: z.string().nullable(),
  date: z.iso.date(),
  amountCents: cents,
  reference: z.string().nullable(),
  reason: z.string().nullable(),
  origin: z
    .enum(["by_hand", "opening", "source_fact", "fund_transfer"])
    .nullable(),
  fundName: z.string().nullable(),
  matchId: z.string().nullable(),
  isMatchedLater: z.boolean(),
  openInEntry: count,
});

export type BookSide = z.infer<typeof bookSideSchema>;

export const matchMembersSchema = z.array(
  z.object({
    isBank: z.boolean(),
    entryId: z.string().nullable(),
    date: z.iso.date().nullable(),
    amountCents: cents.nullable(),
    text: z.string().nullable(),
    counts: z.boolean(),
  }),
);

export type MatchMembers = z.infer<typeof matchMembersSchema>;

export const bankMatchSchema = z.object({
  matchId: z.string(),
  isBroken: z.boolean(),
  members: matchMembersSchema,
});

export type BankMatch = z.infer<typeof bankMatchSchema>;

export const LISTS = ["bank", "books", "matches"] as const;

export type ListName = (typeof LISTS)[number];

const page = { revision: z.number().int().positive(), total: count };

export const reconciliationListSchema = z.discriminatedUnion("list", [
  z.object({
    ...page,
    list: z.literal("bank"),
    items: z.array(bankSideSchema),
  }),
  z.object({
    ...page,
    list: z.literal("books"),
    items: z.array(bookSideSchema),
  }),
  z.object({
    ...page,
    list: z.literal("matches"),
    items: z.array(bankMatchSchema),
  }),
]);

export type ReconciliationList = z.infer<typeof reconciliationListSchema>;

export const finishedReconciliationSchema = z.object({
  reconciliationId: z.string(),
  sequence: z.number().int().positive(),
  recordedAt: z.string(),
  recordedByName: z.string().nullable(),
  figures: reconciliationFiguresSchema,
  openingList: z.array(openingItemSchema),
  openTotal: count,
  openList: z.array(
    z.object({
      entryId: z.string().nullable(),
      openItemId: z.string().nullable(),
      date: z.iso.date(),
      amountCents: cents,
      reference: z.string().nullable(),
      reason: z.string().nullable(),
    }),
  ),
  matchesTotal: count,
  matches: z.array(matchMembersSchema),
});

export type FinishedReconciliation = z.infer<
  typeof finishedReconciliationSchema
>;

export const reconciliationsAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: reconciliationsSchema }),
  blocked,
]);

export const reconciliationAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: reconciliationSchema }),
  blocked,
]);

export const reconciliationListAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: reconciliationListSchema }),
  blocked,
]);

export const finishedReconciliationAnswerSchema = z.discriminatedUnion(
  "state",
  [
    z.object({
      state: z.literal("found"),
      found: finishedReconciliationSchema,
    }),
    blocked,
  ],
);

export const bankEvidenceSchema = z.object({
  legalEntityId: z.string(),
  reconciliationId: z.string(),
  revision: z.number().int().positive(),
  state: reconciliationStateSchema,
  closedMonth: z.iso.date().nullable(),
  mayAccept: z.boolean(),
  isAccepted: z.boolean(),
  changesSha256: z.string(),
  items: reconciliationSchema.shape.evidenceChanges,
  found: count,
  exceptions: z.array(
    z.object({
      sequence: z.number().int().positive(),
      reason: z.string(),
      acceptedAt: z.string(),
      acceptedByName: z.string().nullable(),
      commandId: z.string(),
      countsNow: z.boolean(),
    }),
  ),
});

export type BankEvidence = z.infer<typeof bankEvidenceSchema>;

export const bankEvidenceAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: bankEvidenceSchema }),
  blocked,
]);

const settled = { outcome: z.enum(["applied", "exact_replay"]) };

export const bankLedgerLinkedSchema = z.object({
  ...settled,
  bankAccountId: z.string(),
  revision: z.number().int().positive(),
});

export type BankLedgerLinked = z.infer<typeof bankLedgerLinkedSchema>;

export const reconciliationChangedSchema = z.object({
  ...settled,
  reconciliationId: z.string(),
  revision: z.number().int().positive(),
  matchesUndone: count,
});

export type ReconciliationChanged = z.infer<typeof reconciliationChangedSchema>;

export const reconciliationRefusalSchema = z.enum([
  ...finishRefusals,
  ...bookHoldSchema.options,
  "books_not_started",
  "currency_not_supported",
  "link_is_used",
  "account_retired",
  "account_taken",
  "account_not_linked",
  "end_date_too_early",
  "end_date_in_future",
  "end_date_after_next",
  "opening_balance_missing",
  "opening_not_asked",
  "open_item_too_late",
  "open_item_unknown",
  "open_item_is_matched",
  "open_item_kind_missing",
  "open_item_is_at_bank",
  "is_finished",
  "match_unknown",
  "match_member_unknown",
  "match_member_taken",
  "match_unequal",
  "is_not_finished",
  "later_is_finished",
  "period_hard_closed",
  "nothing_changed",
  "month_not_closed",
  "already_accepted",
  "reason_missing",
  "reason_too_long",
]);

export type ReconciliationRefusal = z.infer<typeof reconciliationRefusalSchema>;

export const RECONCILIATION_REFUSED: Record<ReconciliationRefusal, string> = {
  ...BOOKS_HELD,
  books_not_started: RECONCILIATION_BLOCKED.books_not_started,
  currency_not_supported:
    "This bank account isn’t in US dollars, and books in Asym are kept in US dollars. So it can’t be one of their bank accounts. Enter the money you send to it as an advance or a cost, in the dollars that left your own bank account.",
  link_is_used:
    "A finished reconciliation uses this choice. Reopen every finished reconciliation of this bank account before you change it.",
  account_not_bank:
    "This account of your books isn’t a bank account. Choose another one, or change its kind in the chart of accounts.",
  account_retired:
    "This account of your books is retired, and nothing was ever entered in it. Choose another one.",
  account_taken:
    "Another bank account already belongs to this account of your books.",
  account_not_linked:
    "Say first which account of your books this bank account belongs to.",
  earlier_not_finished: "Finish the reconciliation before this one first.",
  earlier_changed:
    "The bank evidence of an earlier reconciliation changed. Put that one right first.",
  end_date_too_early: "The end date must be later than the last one.",
  end_date_in_future: "This end date hasn’t come yet.",
  end_date_after_next:
    "A later reconciliation has already begun. This end date must be earlier than that one’s.",
  opening_balance_missing:
    "Enter the bank’s balance at the end of the day before your books began.",
  opening_not_asked:
    "This statement begins where the one before it ended, so it takes no other balance and no items from before your books began.",
  open_item_too_late:
    "An item that was still open when your books began must be from before that day.",
  open_item_unknown: "One of these open items isn’t here any more.",
  open_item_is_matched:
    "This open item is already matched. Take the match apart before you change or remove it.",
  open_item_kind_missing:
    "Say for each item whether it wasn’t at the bank yet when your books began, or was already there and is missing in your books.",
  open_item_is_at_bank:
    "The bank showed a row of this amount before your books began. So one item of this amount was already at the bank. Mark it as “Already at the bank, missing in your books”.",
  opening_item_not_entered:
    "An item from before your books began was already at the bank, but your books don’t have it. Enter it in your books first, then match it here with that entry.",
  opening_unexplained:
    "The bank’s balance when your books began and the items still open then don’t add up to your books.",
  is_finished:
    "This reconciliation is finished. Reopen it if something has to change.",
  match_unknown: "This match isn’t here any more.",
  match_member_unknown:
    "One of these rows or lines doesn’t belong to this statement any more.",
  match_member_taken: "One of these rows or lines is already matched.",
  match_unequal:
    "The two sides aren’t equal. Bank rows and lines of the books must come to the same amount, to the cent.",
  evidence_changed:
    "The bank evidence changed. Take the matches apart that hold a row that no longer counts.",
  bank_off:
    "The bank’s rows don’t lead from the balance before to the closing balance.",
  rows_open: "Some bank rows aren’t matched yet.",
  books_off:
    "The matched lines of your books don’t lead from the balance before to the closing balance.",
  second_person_needed:
    "Your organization asks for two people here, one who prepares and one who approves. Asym can’t ask a second person for a reconciliation yet, so nobody can finish it here.",
  is_not_finished: "This reconciliation isn’t finished.",
  later_is_finished:
    "A later reconciliation is finished. Reopen that one first.",
  period_hard_closed:
    "A month it covers is hard closed. Reopen that month first under “Periods”, then this reconciliation.",
  nothing_changed: "The bank evidence is what this one was finished with.",
  month_not_closed:
    "No month it covers is closed for good. Reopen this reconciliation and put it right.",
  already_accepted: "Somebody already accepted this change.",
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${RECONCILIATION_REASON_LIMIT} characters or fewer.`,
};

export const RECONCILIATION_CHANGED =
  "Somebody else changed this reconciliation, so nothing was saved. Check what it says now.";

export const EVIDENCE_CHANGED_AGAIN =
  "The bank evidence or this reconciliation changed in the meantime, so nothing was accepted. Check what changed and accept it again.";

export const openingItemInputSchema = z.strictObject({
  openItemId: z.guid().nullable(),
  date: z.iso.date(),
  reference: z
    .string()
    .max(ENTRY_REFERENCE_LIMIT)
    .refine((text) => /\S/u.test(text) && !/\p{Cc}/u.test(text)),
  amountCents: cents
    .min(-RECONCILIATION_CENTS_LIMIT)
    .max(RECONCILIATION_CENTS_LIMIT)
    .refine((amount) => amount !== 0),
  missingFrom: missingFromSchema.optional(),
});

export type OpeningItemInput = z.infer<typeof openingItemInputSchema>;

export const matchInputSchema = z.strictObject({
  bank: z.array(z.guid()).max(MATCH_MEMBERS_LIMIT),
  books: z
    .array(
      z.union([
        z.strictObject({
          entryId: z.guid(),
          ordinal: z.number().int().positive(),
        }),
        z.strictObject({ openItemId: z.guid() }),
      ]),
    )
    .max(MATCH_MEMBERS_LIMIT),
});

export type MatchInput = z.infer<typeof matchInputSchema>;
