import { z } from "zod";

import { policyBlockSchema } from "./answer";
import {
  connectedCompanySchema,
  connectionRefusalSchema,
} from "./connection-answer";

const factFamilySchema = z.enum([
  "gift",
  "gift_change",
  "processing_fee",
  "payout",
]);

export type FactFamily = z.infer<typeof factFamilySchema>;

const heldFactsSchema = z.object({
  family: factFamilySchema,
  currency: z.string(),
  count: z.int().positive(),
  amount: z.int(),
  lateCount: z.int().nonnegative(),
  lateAmount: z.int(),
});

export type HeldFacts = z.infer<typeof heldFactsSchema>;

const setOfBooksSchema = z.object({
  sequence: z.int().positive(),
  kind: z.enum(["core_ledger", "quickbooks_online", "xero"]),
  state: z.enum(["earlier", "current", "next"]),
  firstDay: z.iso.date().nullable(),
  untilDay: z.iso.date().nullable(),
  reason: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decidedByName: z.string().nullable(),
  company: connectedCompanySchema.nullable(),
  holds: z.array(heldFactsSchema),
});

export type SetOfBooks = z.infer<typeof setOfBooksSchema>;

export const bookChangesSchema = z.object({
  legalEntityId: z.string(),
  legalEntityName: z.string(),
  today: z.iso.date(),
  timeZone: z.string(),
  earliestDay: z.iso.date(),
  latestDay: z.iso.date(),
  currentSequence: z.int().positive().nullable(),
  refusal: connectionRefusalSchema
    .extract([
      "native_books_current",
      "change_scheduled",
      "books_in_preparation",
    ])
    .or(z.literal("not_managed"))
    .nullable(),
  books: z.array(setOfBooksSchema),
  beforeBooks: z.array(heldFactsSchema),
  leftOut: z.array(
    z.object({
      reason: z.enum(["gift_recorded_outside_asym", "test_payment"]),
      count: z.int().positive(),
    }),
  ),
});

export type BookChanges = z.infer<typeof bookChangesSchema>;

export const bookChangesAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), changes: bookChangesSchema }),
  z.object({ state: z.literal("blocked"), reason: policyBlockSchema }),
]);

export type BookChangesAnswer = z.infer<typeof bookChangesAnswerSchema>;
