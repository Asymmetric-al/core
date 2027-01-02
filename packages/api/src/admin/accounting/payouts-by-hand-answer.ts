import { z } from "zod";

import { policyBlockSchema } from "./answer";
import { ENTRY_CENTS_LIMIT } from "./entries-answer";
import {
  EVIDENCE_STATES,
  monthTreatmentSchema,
} from "./evidence-review-answer";
import {
  LATE_PAYOUTS,
  PAYOUT_WAITS,
  payoutDecisionSchema,
} from "./payout-releases-answer";
import {
  BOOKED_PAYOUT_EVENTS,
  PAYOUT_EVENTS,
  TAKE_BACK_PROBLEMS,
} from "./processor-payouts";
import {
  RELEASE_REFUSED,
  recordedLineSchema,
  releaseHeldSchema,
} from "./releases-answer";

import type { JsonObject } from "@asym/database/types";

export const SHARE_LIMIT = 500;

const cents = z.number().int();

const sharesSchema = z
  .array(
    z.strictObject({
      fundId: z.guid(),
      amount: cents
        .min(-ENTRY_CENTS_LIMIT)
        .max(ENTRY_CENTS_LIMIT)
        .refine((amount) => amount !== 0),
    }),
  )
  .min(1)
  .max(SHARE_LIMIT)
  .refine(
    (shares) =>
      new Set(shares.map(({ fundId }) => fundId.toLowerCase())).size ===
      shares.length,
  );

const stepSchema = z.strictObject({
  factId: z.guid(),
  treatment: monthTreatmentSchema,
});

export const askedPayoutSchema = z.union([
  stepSchema.extend({ shares: sharesSchema }),
  stepSchema.extend({ takeBack: z.literal(true) }),
]);

export type AskedPayout = z.infer<typeof askedPayoutSchema>;

export const payoutArgument = (asked: AskedPayout): JsonObject => {
  const step = { fact_id: asked.factId, treatment: asked.treatment };

  return "shares" in asked
    ? {
        ...step,
        shares: asked.shares.map(({ fundId, amount }) => ({
          fund_id: fundId,
          amount,
        })),
      }
    : { ...step, take_back: true };
};

export const PREVIEW_REFUSALS = [
  "core_books_it",
  "release_first",
  "not_for_a_person",
  "payout_not_by_hand",
  ...TAKE_BACK_PROBLEMS,
  "shares_differ",
  "fund_unknown",
  "second_person_needed",
  ...PAYOUT_WAITS,
  ...LATE_PAYOUTS,
] as const;

const refusalSchema = z.object({
  reason: z.enum(PREVIEW_REFUSALS),
  difference: cents.nullable(),
  fundId: z.string().nullable(),
  until: z.iso.date().nullable(),
});

export type PayoutRefusal = z.infer<typeof refusalSchema>;

export const payoutPreviewSchema = z.object({
  legalEntityId: z.string(),
  mayChoose: z.boolean(),
  refusals: z.array(refusalSchema),
  blocks: z.array(releaseHeldSchema),
  payout: z.object({
    factId: z.string(),
    payoutId: z.string(),
    event: z.enum(BOOKED_PAYOUT_EVENTS),
    undoes: z.enum(PAYOUT_EVENTS).nullable(),
    amount: cents,
    state: z.enum(EVIDENCE_STATES),
    happenedOn: z.iso.date(),
    accountingDate: z.iso.date().nullable(),
  }),
  recorded: z.array(recordedLineSchema),
  decision: payoutDecisionSchema.nullable(),
  previewSha256: z.string().length(64).nullable(),
});

export type PayoutPreview = z.infer<typeof payoutPreviewSchema>;

export const payoutPreviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), preview: payoutPreviewSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type PayoutPreviewAnswer = z.infer<typeof payoutPreviewAnswerSchema>;

export const BY_HAND_REFUSED = {
  reason_missing: RELEASE_REFUSED.reason_missing,
  reason_too_long: RELEASE_REFUSED.reason_too_long,
  payout_refused:
    "This can’t be posted any more, so nothing was posted. Check it again to see why.",
};

export type ByHandRefusal = keyof typeof BY_HAND_REFUSED;

export const BY_HAND_CHANGED =
  "Something changed since you looked, so nothing was posted. Look at the payout again.";
