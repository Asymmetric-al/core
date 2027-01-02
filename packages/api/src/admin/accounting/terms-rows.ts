import { z } from "zod";

import {
  donorTermsSchema,
  termsDecidedSchema,
  termsRefusalSchema,
} from "./terms-answer";

export const waitingRow = z.array(
  z.object({ currency: z.string(), gifts: z.number(), amount: z.number() }),
);

export const decisionRow = z
  .object({
    version: z.number(),
    donor_restriction: z.string(),
    support_condition: z.string(),
    held_as: z.string(),
    ends_by: z.string().nullish(),
    ends_on: z.string().nullish(),
    reason: z.string().nullable(),
    reason_kept_back: z.boolean().default(false),
    decided_at: z.string(),
    decided_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    version: row.version,
    donorRestriction: row.donor_restriction,
    supportCondition: row.support_condition,
    heldAs: row.held_as,
    ...(row.ends_by !== undefined && { endsBy: row.ends_by }),
    ...(row.ends_on !== undefined && { endsOn: row.ends_on }),
    reason: row.reason,
    reasonKeptBack: row.reason_kept_back,
    decidedAt: row.decided_at,
    decidedByName: row.decided_by_name,
  }));

const setRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    fund_state: z.string(),
    terms_key: z.string(),
    toward_missionaries: z.boolean(),
    words: z.string().nullable(),
    words_state: z.string(),
    words_kept_back: z.boolean().default(false),
    waiting: waitingRow,
    decisions: z.array(decisionRow),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    fundState: row.fund_state,
    termsKey: row.terms_key,
    towardMissionaries: row.toward_missionaries,
    words: row.words,
    wordsState: row.words_state,
    wordsKeptBack: row.words_kept_back,
    waiting: row.waiting,
    decisions: row.decisions,
  }));

export const donorTermsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    waiting_since: z.string().nullable(),
    sets: z.array(setRow),
    other_waiting: waitingRow,
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    waitingSince: row.waiting_since,
    sets: row.sets,
    otherWaiting: row.other_waiting,
  }))
  .pipe(donorTermsSchema);

export const termsDecidedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    fund_id: z.string(),
    terms_key: z.string(),
    version: z.number(),
    decided_at: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    fundId: row.fund_id,
    termsKey: row.terms_key,
    version: row.version,
    decidedAt: row.decided_at,
  }))
  .pipe(termsDecidedSchema);

export const termsRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: termsRefusalSchema,
});
