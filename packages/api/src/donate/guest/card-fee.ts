import type { Json } from "@asym/database/types";
import { z } from "zod";

import { CARD_FEE_CHOICES, CARD_RATE_BOUNDS_BPS } from "../fee-policy";
import type { CardFee } from "../fee-policy";

export const cardRateBpsSchema = z
  .int()
  .min(CARD_RATE_BOUNDS_BPS.min)
  .max(CARD_RATE_BOUNDS_BPS.max);

const savedCardFee = z
  .object({ choice: z.enum(CARD_FEE_CHOICES), rate_bps: cardRateBpsSchema })
  .transform(({ choice, rate_bps: rateBps }): CardFee => ({ choice, rateBps }));

export const cardFeeOf = (value: Json | undefined): CardFee | null =>
  savedCardFee.safeParse(value).data ?? null;

const savedText = z
  .string()
  .transform((text, context) => {
    try {
      return z.json().parse(JSON.parse(text));
    } catch {
      context.addIssue("not_json");

      return z.NEVER;
    }
  })
  .pipe(savedCardFee);

export const cardFeeChanged = (details: string | null | undefined) =>
  Response.json(
    {
      error: "fee_changed",
      cardFee: savedText.safeParse(details).data ?? null,
    },
    { status: 409 },
  );

export const shownCardRateContact = (shown: {
  coverFees: boolean;
  cardRateBps?: number;
}) =>
  shown.coverFees && shown.cardRateBps !== undefined
    ? { shown_card_rate_bps: shown.cardRateBps }
    : {};
