import { z } from "zod";

import { namedChoicesSchema } from "./named-entries-answer";

const partRow = z
  .object({
    act: z.string(),
    gift_line_id: z.string().nullable(),
    opening_line: z.number().nullable(),
    reference: z.string().nullable(),
    gift_date: z.string().nullable(),
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    stands: z.number(),
    toward_missionary: z.boolean(),
    terms_known: z.boolean(),
    donor_restriction: z.string().nullable(),
    restriction_key: z.string().nullable(),
  })
  .transform((row) => ({
    act: row.act,
    giftLineId: row.gift_line_id,
    openingLine: row.opening_line,
    reference: row.reference,
    giftDate: row.gift_date,
    fundId: row.fund_id,
    fundName: row.fund_name,
    standsCents: row.stands,
    towardMissionary: row.toward_missionary,
    termsKnown: row.terms_known,
    donorRestriction: row.donor_restriction,
    restrictionKey: row.restriction_key,
  }));

const giftRow = z
  .object({
    gift_id: z.string(),
    date: z.string(),
    amount: z.number(),
    state: z.string(),
    entry_id: z.string().nullable(),
    in_kind: z.boolean(),
    funds: z.array(
      z
        .object({
          fund_id: z.string().nullable(),
          fund_name: z.string().nullable(),
          amount: z.number(),
          toward_missionary: z.boolean(),
          terms_key: z.string(),
          terms_decided: z.boolean(),
          own_money: z.boolean(),
        })
        .transform((row) => ({
          fundId: row.fund_id,
          fundName: row.fund_name,
          amountCents: row.amount,
          towardMissionary: row.toward_missionary,
          termsKey: row.terms_key,
          termsDecided: row.terms_decided,
          ownMoney: row.own_money,
        })),
    ),
  })
  .transform((row) => ({
    giftId: row.gift_id,
    date: row.date,
    amountCents: row.amount,
    state: row.state,
    entryId: row.entry_id,
    inKind: row.in_kind,
    funds: row.funds,
  }));

export const namedChoicesRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    parts: z.array(partRow),
    gifts: z.array(giftRow),
    fee_funds: z.array(z.object({ fund_id: z.string(), name: z.string() })),
    fee_fund_id: z.string().nullable(),
    next_gift_id: z.string().nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    parts: row.parts,
    gifts: row.gifts,
    feeFunds: row.fee_funds.map(({ fund_id, name }) => ({
      fundId: fund_id,
      name,
    })),
    feeFundId: row.fee_fund_id,
    nextGiftId: row.next_gift_id,
  }))
  .pipe(namedChoicesSchema);

export const noChoicesRow = z.object({
  outcome: z.enum(["refused", "books_not_started"]),
});
