import { z } from "zod";

const minorSchema = z.string().regex(/^(?:0|-?[1-9]\d*)$/u);

export const openingDigestSchema = z.string().regex(/^[0-9a-f]{64}$/u);

export const openingCauseCodeSchema = z.enum([
  "accounts_missing",
  "already_started",
  "accounts_in_use",
  "time_zone_missing",
  "day_not_begun",
  "earlier_support",
  "gift_not_posted",
  "payment_open",
  "reimbursement_paid",
]);

export type OpeningCauseCode = z.infer<typeof openingCauseCodeSchema>;

export const openingExclusionSchema = z.enum([
  "not_linked",
  "link_stopped",
  "fee_cover",
  "test_payment",
  "returned_before_posting",
  "corrected_record",
]);

export const openingReviewSchema = z.strictObject({
  outcome: z.literal("reviewed"),
  version: z.int().nonnegative(),
  throughDate: z.iso.date(),
  timeZone: z.string().min(1),
  accounts: z
    .array(
      z.strictObject({
        id: z.guid(),
        name: z.string(),
        positionMinor: minorSchema,
      }),
    )
    .min(1),
  leftOut: z.array(
    z.strictObject({
      reason: openingExclusionSchema,
      fundId: z.guid().nullable(),
      fundName: z.string().nullable(),
      facts: z.int().positive(),
      amountMinor: minorSchema,
    }),
  ),
  carriedForward: z.strictObject({
    reimbursements: z.int().nonnegative(),
    amountMinor: minorSchema,
  }),
  statement: z.string().min(1),
  reviewedSha256: openingDigestSchema,
});

export type OpeningReview = z.infer<typeof openingReviewSchema>;

export const openingBlockedSchema = z.strictObject({
  outcome: z.literal("blocked"),
  causes: z
    .array(
      z.strictObject({
        code: openingCauseCodeSchema,
        facts: z.int().positive().nullable(),
        earliestOn: z.iso.date().nullable(),
      }),
    )
    .min(1),
});

export const openingSavedSchema = z.strictObject({
  outcome: z.enum(["applied", "exact_replay"]),
  version: z.int().positive(),
  state: z.enum(["prepared", "withdrawn"]),
  manifestId: z.guid(),
  manifestSha256: openingDigestSchema.nullable(),
  superseded: z.boolean(),
});

const latestOpening = {
  version: z.int().positive(),
  recordedAt: z.iso.datetime({ offset: true }),
  recordedBy: z.string().min(1),
};

const latestOpeningSchema = z.discriminatedUnion("state", [
  z.strictObject({
    ...latestOpening,
    state: z.literal("prepared"),
    throughDate: z.iso.date(),
    timeZone: z.string().min(1),
    manifestSha256: openingDigestSchema,
  }),
  z.strictObject({
    ...latestOpening,
    state: z.literal("withdrawn"),
    throughDate: z.null(),
    timeZone: z.null(),
    manifestSha256: z.null(),
  }),
]);

export const openingsSchema = z.strictObject({
  outcome: z.literal("found"),
  legalEntities: z
    .array(
      z.strictObject({
        id: z.guid(),
        name: z.string().min(1),
        timeZone: z.string().min(1).nullable(),
        today: z.iso.date().nullable(),
        currencies: z.array(
          z.strictObject({
            currency: z.string().regex(/^[a-z]{3}$/u),
            accounts: z.int().positive(),
            opening: latestOpeningSchema.nullable(),
          }),
        ),
      }),
    )
    .min(1),
});

export type Openings = z.infer<typeof openingsSchema>;
