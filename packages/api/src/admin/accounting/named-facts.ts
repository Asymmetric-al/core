import { z } from "zod";

export const NAMED_WORDS_LIMIT = 500;

export const NAMED_ACTS = [
  "condition_met",
  "agent_money_passed_on",
  "gift_in_kind",
  "gift_from_history",
] as const;

export type NamedAct = (typeof NAMED_ACTS)[number];

export const namedFactSchema = z.object({
  act: z.enum(NAMED_ACTS),
  given: z.string().nullable(),
  valued: z.string().nullable(),
  file: z.object({ fileId: z.string(), contentType: z.string() }).nullable(),
  gifts: z.array(
    z.object({
      giftId: z.string().nullable(),
      date: z.iso.date().nullable(),
      amountCents: z.number().int().nonnegative(),
      openingLine: z.number().int().positive().nullable(),
      reference: z.string().nullable(),
    }),
  ),
});

export type NamedFact = z.infer<typeof namedFactSchema>;
