import { z } from "zod";

import { BLOCKED, policyBlockSchema } from "./answer";
import { ENTRY_CENTS_LIMIT } from "./entries-answer";
import { restrictionKeySchema } from "./terms-answer";

import type { PolicyBlock } from "./answer";
import type { JsonObject } from "@asym/database/types";

export const askedTransferSchema = z
  .strictObject({
    act: z.enum(["loan", "repayment"]).optional(),
    loanId: z.guid().optional(),
    dueOn: z.iso.date().nullish(),
    entryDate: z.iso.date(),
    entryKind: z.enum(["ordinary", "adjusting"]),
    reason: z.string(),
    reference: z.string().nullable(),
    accountId: z.guid(),
    fromFundId: z.guid(),
    toFundId: z.guid(),
    restrictionKey: restrictionKeySchema.nullable(),
    amountCents: z.number().int().positive().max(ENTRY_CENTS_LIMIT),
    sameTerms: z.boolean(),
  })
  .refine(({ fromFundId, toFundId }) => fromFundId !== toFundId)
  .refine(
    ({ act, loanId, dueOn, sameTerms, restrictionKey }) =>
      (act === "repayment") === (loanId !== undefined) &&
      (act === "loan" || !dueOn) &&
      (!act || (!sameTerms && restrictionKey === null)),
  );

export type AskedTransfer = z.infer<typeof askedTransferSchema>;

export const transferArgument = (transfer: AskedTransfer): JsonObject => ({
  ...(transfer.act && { act: transfer.act }),
  ...(transfer.loanId && { loan_id: transfer.loanId }),
  ...(transfer.dueOn && { due_on: transfer.dueOn }),
  entry_date: transfer.entryDate,
  entry_kind: transfer.entryKind,
  reason: transfer.reason,
  reference: transfer.reference,
  account_id: transfer.accountId,
  from_fund_id: transfer.fromFundId,
  to_fund_id: transfer.toFundId,
  restriction_key: transfer.restrictionKey,
  amount: transfer.amountCents,
  same_terms: transfer.sameTerms,
});

export const TRANSFER_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you move any money.",
};

const loanAmount = z.number().int().nonnegative();
const pair = { lenderId: z.guid(), borrowerId: z.guid() };

const openingPairSchema = z.object({
  ...pair,
  amountCents: loanAmount.positive(),
});

export const fundLoansSchema = z.object({
  legalEntityId: z.guid(),
  openingEntryId: z.guid().nullable(),
  loans: z.array(
    z.object({
      ...pair,
      loanId: z.guid(),
      lender: z.string(),
      borrower: z.string(),
      dueOn: z.iso.date().nullable(),
      late: z.boolean(),
      lentCents: loanAmount.positive(),
      paidCents: loanAmount,
      openCents: loanAmount,
      entryIds: z.array(z.guid()),
      fromOpening: z.boolean(),
    }),
  ),
  unpaired: z.array(
    z.object({
      fundId: z.guid(),
      name: z.string(),
      side: z.enum(["lender", "borrower"]),
      amountCents: loanAmount.positive(),
    }),
  ),
  suggestions: z.array(openingPairSchema),
});

export type FundLoans = z.infer<typeof fundLoansSchema>;

export type FundLoan = FundLoans["loans"][number];

export type OpeningPair = z.infer<typeof openingPairSchema>;

export const fundLoansAnswerSchema = z.discriminatedUnion("state", [
  fundLoansSchema.extend({ state: z.literal("found") }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export const openingLoanSchema = openingPairSchema.extend({
  openingEntryId: z.guid(),
  commandId: z.guid(),
});

export const loanRecordedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  loanId: z.guid(),
});
