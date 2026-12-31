import { z } from "zod";

import { cardRateBpsSchema } from "../../../../../packages/api/src/donate/guest/card-fee";

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  .toLowerCase();

const digest = z.string().regex(/^[0-9a-f]{64}$/);

const name = z.string().trim().max(200).nullish();

const lineSchema = z
  .object({
    fundId: uuid.optional(),
    missionaryId: uuid.optional(),
    amountCents: z.int().positive(),
  })
  .refine(
    (line) => (line.fundId === undefined) !== (line.missionaryId === undefined),
  );

export const earlierShownTerms = z
  .array(z.object({ fundId: uuid, digest }))
  .max(99)
  .optional()
  .catch(undefined);

const contact = z.object({
  email: z.string().min(3).max(254),
  firstName: name,
  lastName: name,
  address: z.record(z.string(), z.string().max(500)).nullish(),
});

const earlierOneTimeBody = z.object({
  key: z.string().min(1).max(200),
  surface: z.enum(["website", "donor_account"]).default("website"),
  mode: z.enum(["guest", "signed_in"]).default("guest"),
  lines: z.array(lineSchema).min(1).max(99),
  coverFees: z.boolean(),
  cardRateBps: cardRateBpsSchema.optional(),
  paymentMethod: z.literal("card"),
  isAnonymous: z.boolean(),
  sourceCode: z.string().max(200).nullish(),
  contact,
  challengeToken: z.string().nullish(),
  repeatDecision: z
    .enum(["confirmed_repeat", "confirmed_unchecked"])
    .optional(),
  sourceSiteId: z.string().max(100).nullish(),
  fundTerms: earlierShownTerms,
});

const earlierMonthlyBody = z
  .object({
    key: z.string().min(1).max(200),
    mode: z.enum(["guest", "signed_in"]),
    surface: z.enum(["website", "donor_account"]),
    cadence: z.literal("monthly"),
    anchorDate: z.iso.date(),
    lines: z.tuple([lineSchema], lineSchema),
    paymentMethod: z.literal("card"),
    coverFees: z.boolean(),
    cardRateBps: cardRateBpsSchema.optional(),
    isAnonymous: z.boolean(),
    contact,
    sourceCode: z.string().max(200).nullish(),
    sourceSiteId: uuid.nullish(),
    challengeToken: z.string().trim().min(1),
    fundTerms: earlierShownTerms,
    restart: z
      .object({ groupId: uuid, known: z.array(uuid).max(100) })
      .optional(),
  })
  .refine((body) => body.lines.length + Number(body.coverFees) <= 20);

export const earlierBody = (monthly: boolean) =>
  monthly ? earlierMonthlyBody : earlierOneTimeBody;

export const earlierShownTermsContact = (
  shown: z.output<typeof earlierShownTerms>,
) =>
  shown !== undefined && shown.length > 0
    ? {
        shown_terms: Object.fromEntries(
          shown.map((terms) => [terms.fundId, terms.digest]),
        ),
      }
    : {};
