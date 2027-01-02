import { z } from "zod";

import {
  placedGiftsDecidedSchema,
  placedGiftsSchema,
} from "./placed-gifts-answer";
import { termsRefusalSchema } from "./terms-answer";
import { decisionRow, waitingRow } from "./terms-rows";

const fundRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    fund_state: z.string(),
    toward_missionaries: z.boolean(),
    to_decide: z.number(),
    waiting: waitingRow,
    decided: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    fundState: row.fund_state,
    towardMissionaries: row.toward_missionaries,
    toDecide: row.to_decide,
    waiting: row.waiting,
    decided: row.decided,
  }));

const donorLineRow = z
  .object({
    fund_name: z.string().nullable(),
    toward_missionary: z.boolean(),
    is_fee_cover: z.boolean(),
    amount: z.number(),
    words: z.string().nullable(),
    words_state: z.string(),
  })
  .transform((row) => ({
    fundName: row.fund_name,
    towardMissionary: row.toward_missionary,
    isFeeCover: row.is_fee_cover,
    amount: row.amount,
    words: row.words,
    wordsState: row.words_state,
  }));

const stepRow = z
  .object({
    step: z.string(),
    at: z.string(),
    by_name: z.string().nullable(),
    reason: z.string().nullable(),
    reason_state: z.string(),
  })
  .transform((row) => ({
    step: row.step,
    at: row.at,
    byName: row.by_name,
    reason: row.reason,
    reasonState: row.reason_state,
  }));

const lineRow = z
  .object({
    terms_key: z.string(),
    contribution_id: z.string().nullable(),
    gift_date: z.string(),
    amount: z.number(),
    gift_amount: z.number(),
    currency: z.string(),
    placed: z.string(),
    waiting: z.boolean(),
    in_books: z.boolean(),
    donor_lines_kind: z.string().nullable(),
    donor_lines: z.array(donorLineRow),
    steps: z.array(stepRow),
    decisions: z.array(decisionRow),
  })
  .transform((row) => ({
    termsKey: row.terms_key,
    contributionId: row.contribution_id,
    giftDate: row.gift_date,
    amount: row.amount,
    giftAmount: row.gift_amount,
    currency: row.currency,
    placed: row.placed,
    waiting: row.waiting,
    inBooks: row.in_books,
    donorLinesKind: row.donor_lines_kind,
    donorLines: row.donor_lines,
    steps: row.steps,
    decisions: row.decisions,
  }));

export const placedGiftsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    waiting_since: z.string().nullable(),
    funds: z.array(fundRow),
    more: z.boolean(),
    lines: z.array(lineRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    waitingSince: row.waiting_since,
    funds: row.funds,
    more: row.more,
    lines: row.lines,
  }))
  .pipe(placedGiftsSchema);

export const placedGiftsDecidedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    fund_id: z.string(),
    lines: z.array(
      z
        .object({
          terms_key: z.string(),
          version: z.number(),
          decided_at: z.string(),
        })
        .transform((row) => ({
          termsKey: row.terms_key,
          version: row.version,
          decidedAt: row.decided_at,
        })),
    ),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    fundId: row.fund_id,
    lines: row.lines,
  }))
  .pipe(placedGiftsDecidedSchema);

export const placedGiftsRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: termsRefusalSchema,
});
