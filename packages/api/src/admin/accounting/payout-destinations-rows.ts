import { z } from "zod";

import {
  destinationLinkedSchema,
  destinationRefusalSchema,
  payoutDestinationsSchema,
} from "./payout-destinations-answer";

const destinationRow = z
  .object({
    settlement_account_id: z.string(),
    destination_id: z.string(),
    livemode: z.boolean(),
    payouts: z.number(),
    last_payout: z
      .object({
        payout_id: z.string(),
        amount: z.number(),
        currency: z.string(),
        arrival_date: z.string(),
      })
      .transform(
        ({ payout_id: payoutId, arrival_date: arrivalDate, ...payout }) => ({
          payoutId,
          arrivalDate,
          ...payout,
        }),
      ),
    revision: z.number(),
    bank_account_id: z.string().nullable(),
    problem: z.string().nullable(),
  })
  .transform((row) => ({
    settlementAccountId: row.settlement_account_id,
    destinationId: row.destination_id,
    livemode: row.livemode,
    payouts: row.payouts,
    lastPayout: row.last_payout,
    revision: row.revision,
    bankAccountId: row.bank_account_id,
    problem: row.problem,
  }));

const bankRow = z
  .object({
    id: z.string(),
    label: z.string(),
    last4: z.string().nullable(),
    currency: z.string(),
    account: z
      .object({
        number: z.string().nullable(),
        name: z.string(),
        retired: z.boolean(),
      })
      .nullable(),
  })
  .transform(({ id: bankAccountId, ...bank }) => ({ bankAccountId, ...bank }));

export const payoutDestinationsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    may_change: z.boolean(),
    destinations: z.array(destinationRow),
    bank_accounts: z.array(bankRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    mayChange: row.may_change,
    destinations: row.destinations,
    bankAccounts: row.bank_accounts,
  }))
  .pipe(payoutDestinationsSchema);

export const destinationLinkedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    revision: z.number(),
  })
  .transform(({ legal_entity_id: legalEntityId, ...linked }) => ({
    legalEntityId,
    ...linked,
  }))
  .pipe(destinationLinkedSchema);

export const destinationRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: destinationRefusalSchema,
});
