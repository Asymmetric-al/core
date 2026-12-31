import { z } from "zod";

export const OPENING_LINE_LIMIT = 500;

export const OPENING_CENTS_LIMIT = 9_999_999_999_999;

export const OPENING_TEXT_LIMITS = {
  account: 20,
  source: 200,
  reason: 500,
  purpose: 500,
  giftReference: 100,
  fileLabel: 100,
} as const;

const text = (limit: number) =>
  z
    .string()
    .max(limit)
    .regex(/^\P{Cc}*$/u)
    .regex(/\S/u)
    .nullable();

const cents = z
  .number()
  .int()
  .min(-OPENING_CENTS_LIMIT)
  .max(OPENING_CENTS_LIMIT)
  .nullable();

export const openingLineSchema = z.strictObject({
  account: text(OPENING_TEXT_LIMITS.account),
  fundId: z.guid().toLowerCase().nullable(),
  balance: cents,
  closingBalance: cents,
  source: text(OPENING_TEXT_LIMITS.source),
  reason: text(OPENING_TEXT_LIMITS.reason),
  purpose: text(OPENING_TEXT_LIMITS.purpose),
  endsOn: z.iso.date().nullable(),
  dateAlone: z.boolean().nullish(),
  perpetual: z.boolean().nullable(),
  giftId: z.guid().toLowerCase().nullable(),
  giftReference: text(OPENING_TEXT_LIMITS.giftReference),
  fileId: z.guid().toLowerCase().nullable(),
});

export type OpeningLine = z.infer<typeof openingLineSchema>;

export const openingPackageSchema = z.strictObject({
  oldBooksAfterOpening: z.enum(["none", "exist"]).nullable(),
  lines: z.array(openingLineSchema).max(OPENING_LINE_LIMIT),
});

export type OpeningPackage = z.infer<typeof openingPackageSchema>;
