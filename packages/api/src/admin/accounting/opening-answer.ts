import { z } from "zod";

import {
  BOOKS_REFUSED,
  BOOKS_YES_NO,
  booksRefusalSchema,
  policyBlockSchema,
} from "./answer";
import { ACCOUNT_ROLES } from "./native-choices";
import { openingLineSchema } from "./opening-package";

export const OPENING_FILE_SHOWS = [
  "donor_terms",
  "accountant_schedule",
  "unpaid_bills",
  "other_record",
] as const;

export const openingFileShowsSchema = z.enum(OPENING_FILE_SHOWS);

export type OpeningFileShows = z.infer<typeof openingFileShowsSchema>;

export const OPENING_FINDINGS = [
  "account_missing",
  "account_unknown",
  "account_starts_at_zero",
  "control_account",
  "fund_missing",
  "fund_unknown",
  "fund_of_one_worker",
  "fund_takes_no_restricted_money",
  "balance_missing",
  "balance_on_wrong_side",
  "closing_not_expected",
  "source_missing",
  "closing_missing",
  "difference_without_reason",
  "purpose_missing",
  "duration_missing",
  "date_effect_missing",
  "perpetual_with_end",
  "restriction_ended",
  "evidence_unknown",
  "evidence_rule_not_decided",
  "evidence_missing",
  "evidence_of_other_kind",
  "bills_missing",
  "gift_missing",
  "gift_named_twice",
  "gift_unknown",
  "gift_after_opening",
  "gift_of_other_fund",
  "gift_repeated",
  "gift_amount_too_large",
  "gift_owed_too_much",
  "gift_change_unfinished",
  "gifts_on_one_line",
  "dispute_not_carried",
  "dispute_above_the_gift",
  "dispute_not_recorded",
  "dispute_without_program_fund",
  "lines_missing",
  "fund_unbalanced",
  "closing_unbalanced",
  "fund_loans_unequal",
  "fund_loans_unmatchable",
  "old_books_not_answered",
  "old_books_not_closed",
] as const;

const openingFindingSchema = z.object({
  reason: z.enum(OPENING_FINDINGS),
  line: z.number().int().positive().nullable(),
  fundId: z.string().nullable(),
  amount: z.number().int().nullable(),
  reference: z.string().nullable(),
});

export type OpeningFinding = z.infer<typeof openingFindingSchema>;

const cents = z.number().int().nonnegative();

const disputePart = z.object({
  fundId: z.string().nullable(),
  fundName: z.string().nullable(),
  amount: cents,
  carried: z.number().int(),
});

const disputePartSchema = z.union([
  disputePart.extend({
    withoutProgramFund: z.boolean(),
    ofOneWorker: z.never().optional(),
  }),
  disputePart.extend({
    ofOneWorker: z.boolean(),
    withoutProgramFund: z.never().optional(),
  }),
]);

const atTheProcessorSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("not_read") }),
  z.object({
    state: z.literal("payout_arrival_unclear"),
    amount: z.number().int(),
    undecided: z.number().int(),
    unclearPayouts: z.number().int().positive(),
  }),
  z.object({
    state: z.literal("read"),
    amount: z.number().int(),
    undecided: z.number().int(),
    onItsWay: z.number().int(),
    payouts: z.number().int().nonnegative(),
  }),
]);

export const openingReviewSchema = z.object({
  legalEntityId: z.string(),
  preparation: z.number().int().positive(),
  contentSha256: z.string().length(64),
  state: z.enum(["open", "approved", "abandoned", "replaced"]),
  attested: z.boolean(),
  savedAt: z.string(),
  savedByName: z.string().nullable(),
  outsideBooks: z.enum(BOOKS_YES_NO),
  oldBooksAfterOpening: z.enum(BOOKS_YES_NO).nullable(),
  entryId: z.string().nullable(),
  findings: z.array(openingFindingSchema),
  lines: z.array(
    openingLineSchema.extend({
      line: z.number().int().positive(),
      accountRole: z.enum(ACCOUNT_ROLES).nullable(),
      accountName: z.string().nullable(),
    }),
  ),
  funds: z.array(
    z.object({
      fundId: z.string(),
      fundName: z.string().nullable(),
      debitAmount: cents,
      creditAmount: cents,
      closingBalance: z.number().int().nullable(),
    }),
  ),
  fundChoices: z.array(z.object({ fundId: z.string(), fundName: z.string() })),
  files: z.array(
    z.object({
      fileId: z.string(),
      shows: openingFileShowsSchema,
      label: z.string(),
      keptAt: z.string(),
      keptByName: z.string().nullable(),
    }),
  ),
  filesCanBeAdded: z.boolean(),
  giftsBefore: z.array(
    z.object({
      fundId: z.string().nullable(),
      fundName: z.string().nullable(),
      gifts: cents,
      amount: cents,
    }),
  ),
  openDisputes: z.array(
    z.object({
      giftId: z.string().nullable(),
      reference: z.string().nullable(),
      giftDate: z.string().nullable(),
      amount: cents.nullable(),
      beyond: cents,
      unrecorded: z.boolean(),
      parts: z.array(disputePartSchema),
    }),
  ),
  atTheProcessor: atTheProcessorSchema.nullable().default(null),
  version: z.number().int().positive(),
  versions: z.array(
    z.object({
      preparation: z.number().int().positive(),
      version: z.number().int().positive(),
      savedAt: z.string(),
      savedByName: z.string().nullable(),
    }),
  ),
});

export type OpeningReview = z.infer<typeof openingReviewSchema>;

export type OpeningReviewLine = OpeningReview["lines"][number];

export type OpeningFile = OpeningReview["files"][number];

export const openingReviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), review: openingReviewSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type OpeningReviewAnswer = z.infer<typeof openingReviewAnswerSchema>;

export const openingFileStartedSchema = z.object({
  fileId: z.string(),
  uploadUrl: z.string(),
});

export const openingFileCheckedSchema = z.object({ fileId: z.string() });

export const openingFileKeptSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  fileId: z.string(),
});

export type OpeningFileKept = z.infer<typeof openingFileKeptSchema>;

export const openingFileRefusalSchema = z.enum([
  ...booksRefusalSchema.options,
  "file_missing",
]);

export type OpeningFileRefusal = z.infer<typeof openingFileRefusalSchema>;

export const OPENING_FILE_REFUSED: Record<OpeningFileRefusal, string> = {
  ...BOOKS_REFUSED,
  file_missing: "The uploaded file isn’t here any more. Choose the file again.",
};
