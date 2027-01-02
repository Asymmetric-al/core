import { z } from "zod";

export const reviewedDigest = z.string().regex(/^[0-9a-f]{64}$/u);

const change = z.strictObject({
  account: z.string(),
  kind: z.enum([
    "gift",
    "gift_reversal",
    "gift_moved",
    "gift_correction",
    "gift_reinstated",
  ]),
  day: z.iso.date(),
  amountMinor: z.string().regex(/^-?[1-9]\d*$/u),
});

const item = z
  .strictObject({
    giftId: z.guid(),
    contributionId: z.guid().nullish(),
    giftDay: z.iso.date(),
    cause: z
      .enum([
        "missing_link",
        "coverage_gap",
        "overlap",
        "giving_review",
        "policy_changed",
      ])
      .nullable(),
    reviewedSha256: reviewedDigest.nullable(),
    changes: z.array(change),
  })
  .refine((row) =>
    row.cause === null
      ? row.reviewedSha256 !== null && row.changes.length > 0
      : row.reviewedSha256 === null && row.changes.length === 0,
  );

export const openingCorrectionsSchema = z.strictObject({
  outcome: z.literal("found"),
  version: z.int().nonnegative(),
  firstDay: z.iso.date(),
  timeZone: z.string(),
  exponent: z.int().min(0).max(20),
  checkedAt: z.iso.datetime({ offset: true }),
  after: z.guid().nullable(),
  gaps: z.array(
    z.enum(["gift_not_posted", "payment_open", "reimbursement_paid"]),
  ),
  items: z.array(item).max(10),
});

export const correctionReceiptSchema = z.strictObject({
  outcome: z.enum(["applied", "exact_replay"]),
  commandId: z.guid(),
  version: z.int().positive(),
  recordedAt: z.iso.datetime({ offset: true }),
});

export type OpeningCorrectionsAnswer = z.infer<typeof openingCorrectionsSchema>;

export type OpeningCorrection = z.infer<typeof item>;
