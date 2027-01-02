import { z } from "zod";

import { processorMoneySchema } from "./processor-money-answer";

const sideRow = z.object({
  books: z.number(),
  processor: z.number().nullable(),
  explained: z.array(
    z
      .object({ reason: z.string(), count: z.number(), amount: z.number() })
      .transform(({ reason: cause, ...part }) => ({ cause, ...part })),
  ),
  unexplained: z.number().nullable(),
});

const fundRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    there: z.number(),
    on_its_way: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    there: row.there,
    onItsWay: row.on_its_way,
  }));

export const processorMoneyRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    accounts: z.number(),
    known_until: z.string().nullable(),
    funds: z.array(fundRow),
    there: sideRow,
    on_its_way: sideRow,
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    accounts: row.accounts,
    knownUntil: row.known_until,
    funds: row.funds,
    there: row.there,
    onItsWay: row.on_its_way,
  }))
  .pipe(processorMoneySchema);
