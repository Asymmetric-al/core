import { z } from "zod";

import { MOVEMENT_WAITS } from "./payout-releases-answer";
import { reconciliationBlockSchema } from "./reconciliation-answer";

const MONEY_CAUSES = [
  ...MOVEMENT_WAITS,
  "arrival_not_released",
  "return_not_released",
  "left_behind",
  "not_at_the_processor",
  "opening_differs",
] as const;

export type MoneyCause = (typeof MONEY_CAUSES)[number];

const cents = z.number().int();

const count = z.number().int().nonnegative();

const moneySideSchema = z
  .object({
    books: cents,
    processor: cents.nullable(),
    explained: z.array(
      z.object({
        cause: z.enum(MONEY_CAUSES),
        count: count.positive(),
        amount: cents,
      }),
    ),
    unexplained: cents.nullable(),
  })
  .refine(({ books, processor, explained, unexplained }) =>
    processor === null || unexplained === null
      ? processor === unexplained
      : explained.reduce((sum, { amount }) => sum + amount, books) +
          unexplained ===
        processor,
  );

export type MoneySide = z.infer<typeof moneySideSchema>;

export const processorMoneySchema = z.object({
  legalEntityId: z.string(),
  accounts: count,
  knownUntil: z.string().nullable(),
  funds: z.array(
    z.object({
      fundId: z.string(),
      fundName: z.string().nullable(),
      there: cents,
      onItsWay: cents,
    }),
  ),
  there: moneySideSchema,
  onItsWay: moneySideSchema,
});

export type ProcessorMoney = z.infer<typeof processorMoneySchema>;

export const processorMoneyAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: processorMoneySchema }),
  z.object({ state: z.literal("blocked"), reason: reconciliationBlockSchema }),
]);
