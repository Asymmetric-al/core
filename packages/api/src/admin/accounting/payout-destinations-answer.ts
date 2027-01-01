import { z } from "zod";

import { BOOKS_REASON_LIMIT } from "./answer";
import {
  RECONCILIATION_BLOCKED,
  reconciliationBlockSchema,
} from "./reconciliation-answer";

import type { ReconciliationBlock } from "./reconciliation-answer";

export const DESTINATION_PROBLEMS = [
  "destination_not_linked",
  "bank_not_in_books",
  "bank_account_retired",
] as const;

export type DestinationProblem = (typeof DESTINATION_PROBLEMS)[number];

const count = z.number().int().nonnegative();

const payoutDestinationSchema = z.object({
  settlementAccountId: z.string(),
  destinationId: z.string(),
  livemode: z.boolean(),
  payouts: count.positive(),
  lastPayout: z.object({
    payoutId: z.string(),
    amount: z.number().int(),
    currency: z.string().regex(/^[a-z]{3}$/u),
    arrivalDate: z.iso.date(),
  }),
  revision: count,
  bankAccountId: z.string().nullable(),
  problem: z.enum(DESTINATION_PROBLEMS).nullable(),
});

export type PayoutDestination = z.infer<typeof payoutDestinationSchema>;

const destinationBankSchema = z.object({
  bankAccountId: z.string(),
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
});

export type DestinationBank = z.infer<typeof destinationBankSchema>;

export const payoutDestinationsSchema = z.object({
  legalEntityId: z.string(),
  mayChange: z.boolean(),
  destinations: z.array(payoutDestinationSchema),
  bankAccounts: z.array(destinationBankSchema),
});

export type PayoutDestinations = z.infer<typeof payoutDestinationsSchema>;

export const payoutDestinationsAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), found: payoutDestinationsSchema }),
  z.object({
    state: z.literal("blocked"),
    reason: reconciliationBlockSchema,
  }),
]);

export type PayoutDestinationsAnswer = z.infer<
  typeof payoutDestinationsAnswerSchema
>;

export const destinationLinkedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  legalEntityId: z.string(),
  revision: z.number().int().positive(),
});

export type DestinationLinked = z.infer<typeof destinationLinkedSchema>;

export const destinationRefusalSchema = z.enum([
  "books_not_started",
  "currency_not_supported",
  "nothing_changes",
  "reason_missing",
  "reason_too_long",
]);

export type DestinationRefusal = z.infer<typeof destinationRefusalSchema>;

export const DESTINATION_BLOCKED: Record<ReconciliationBlock, string> = {
  ...RECONCILIATION_BLOCKED,
  setup_not_started:
    "Start accounting setup before you say where your payouts go.",
};

export const DESTINATION_REFUSED: Record<DestinationRefusal, string> = {
  books_not_started: RECONCILIATION_BLOCKED.books_not_started,
  currency_not_supported:
    "This bank account isn’t in US dollars. Books in Asym are kept in US dollars.",
  nothing_changes: "Your payouts already go to this bank account here.",
  reason_missing: "Give a reason.",
  reason_too_long: `Keep the reason to ${BOOKS_REASON_LIMIT} characters or fewer.`,
};

export const DESTINATION_CHANGED =
  "Somebody else changed this, so nothing was saved. Check what it says now.";
