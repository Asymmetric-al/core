import { z } from "zod";

import { policyBlockSchema } from "./answer";
import {
  TERMS_REFUSED,
  termsDecisionSchema,
  waitingSchema,
} from "./terms-answer";
import type { TermsRefusal } from "./terms-answer";

export const PLACED_GIFTS_LIMIT = 100;

export const placedGiftKeySchema = z
  .string()
  .regex(/^(?:missionary:)?line:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);

export const PLACED_STATES = [
  "changed_in_review",
  "chosen_by_staff",
  "allocated_by_staff",
  "line_not_identified",
  "terms_version_not_found",
  "not_recorded",
] as const;

export type PlacedState = (typeof PLACED_STATES)[number];

const placedFundSchema = z.object({
  fundId: z.string(),
  fundName: z.string().nullable(),
  fundState: z.enum(["open", "closed", "missionary"]),
  towardMissionaries: z.boolean(),
  toDecide: z.number().int().nonnegative(),
  waiting: z.array(waitingSchema),
  decided: z.number().int().nonnegative(),
});

export type PlacedFund = z.infer<typeof placedFundSchema>;

const donorLineSchema = z.object({
  fundName: z.string().nullable(),
  towardMissionary: z.boolean(),
  isFeeCover: z.boolean(),
  amount: z.number().int().positive(),
  words: z.string().nullable(),
  wordsState: z.enum(["shown", "none_saved", "removed", "hidden"]),
});

export type DonorLine = z.infer<typeof donorLineSchema>;

const donorLinesKindSchema = z.enum(["given", "signed_up"]);

export type DonorLinesKind = z.infer<typeof donorLinesKindSchema>;

const placingStepSchema = z.object({
  step: z.enum(["taken_in", "changed"]),
  at: z.string(),
  byName: z.string().nullable(),
  reason: z.string().nullable(),
  reasonState: z.enum(["shown", "not_kept", "hidden"]),
});

export type PlacingStep = z.infer<typeof placingStepSchema>;

const placedGiftSchema = z.object({
  termsKey: placedGiftKeySchema,
  contributionId: z.string().nullable(),
  giftDate: z.iso.date(),
  amount: z.number().int(),
  giftAmount: z.number().int(),
  currency: z.string().length(3),
  placed: z.enum(PLACED_STATES),
  waiting: z.boolean(),
  inBooks: z.boolean(),
  donorLinesKind: donorLinesKindSchema.nullable(),
  donorLines: z.array(donorLineSchema),
  steps: z.array(placingStepSchema),
  decisions: z.array(termsDecisionSchema),
});

export type PlacedGift = z.infer<typeof placedGiftSchema>;

export const placedGiftsSchema = z.object({
  legalEntityId: z.string(),
  waitingSince: z.iso.date().nullable(),
  funds: z.array(placedFundSchema),
  more: z.boolean(),
  lines: z.array(placedGiftSchema).max(PLACED_GIFTS_LIMIT),
});

export type PlacedGifts = z.infer<typeof placedGiftsSchema>;

export const placedGiftsAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: placedGiftsSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type PlacedGiftsAnswer = z.infer<typeof placedGiftsAnswerSchema>;

export const placedGiftsDecidedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  fundId: z.string(),
  lines: z
    .array(
      z.object({
        termsKey: placedGiftKeySchema,
        version: z.number().int().positive(),
        decidedAt: z.string(),
      }),
    )
    .min(1)
    .max(PLACED_GIFTS_LIMIT),
});

export type PlacedGiftsDecided = z.infer<typeof placedGiftsDecidedSchema>;

export const PLACED_GIFTS_REFUSED: Record<TermsRefusal, string> = {
  ...TERMS_REFUSED,
  terms_not_found:
    "One of these gifts can’t be decided here any more, so nothing was saved. Check what the page shows now.",
  nothing_changed:
    "One of these gifts already has exactly this answer, so nothing was saved. Leave it out and try again.",
};

export const PLACED_GIFTS_CHANGED =
  "One of these gifts was decided in the meantime, so nothing was saved. Check what the page says now.";
