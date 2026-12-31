"use client";

import { createCollection } from "@tanstack/db";
import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { getQueryClient } from "../providers/query-client";

// Route-backed transition collection. Donor history needs receipt/payment
// redaction from the donor portal server read model until the live query shape
// can prove equivalent behavior without exposing finance internals.
const donorHistoryTransactionSchema = z.object({
  id: z.string().min(1),
  date: z.string(),
  dateKind: z.literal("started").optional(),
  amount: z.number(),
  amountCents: z.number().optional(),
  refundedAmount: z.number().optional(),
  refundedAmountCents: z.number().optional(),
  reversedAmountCents: z.number().optional(),
  currency: z.string().optional(),
  statementYear: z.number().int().nullable().optional(),
  olderGiftsOmitted: z.boolean().optional(),
  olderGiftsCutDay: z.string().optional(),
  /** The missionary the gift supports, or the fund when it has none. */
  recipient: z.string().min(1),
  recipientAvatar: z.string().optional(),
  fund: z.string().nullable(),
  purposes: z
    .array(
      z.object({
        name: z.string(),
        amountCents: z.number().nullable(),
        keptCents: z.number().optional(),
      }),
    )
    .optional(),
  feeCoverCents: z.number().optional(),
  isAnonymous: z.literal(true).optional(),
  type: z.enum(["Recurring", "One-Time"]),
  /** How it was paid, in plain words ("Card", "Bank account (ACH)"). */
  method: z.string().min(1),
  status: z.enum([
    "Paid",
    "Received",
    "Processing",
    "Failed",
    "Refunded",
    "Voided",
    "Reversed",
  ]),
  receiptFile: z
    .discriminatedUnion("state", [
      z.object({ state: z.literal("ready"), url: z.string().min(1) }),
      z.object({ state: z.literal("pending") }),
      z.object({ state: z.literal("reissuing") }),
      z.object({ state: z.literal("unavailable") }),
      z.object({ state: z.literal("not_due") }),
    ])
    .optional(),
});

export type DonorHistoryTransaction = z.infer<
  typeof donorHistoryTransactionSchema
>;

const DONOR_HISTORY_TRANSACTIONS_SEED: DonorHistoryTransaction[] = [
  {
    id: "TX-10492",
    date: "2024-10-24T10:30:00",
    amount: 100,
    recipient: "The Miller Family",
    fund: null,
    type: "Recurring",
    method: "Card",
    status: "Paid",
  },
  {
    id: "TX-10355",
    date: "2024-09-12T14:15:00",
    amount: 500,
    recipient: "Clean Water Initiative",
    fund: null,
    type: "One-Time",
    method: "Card",
    status: "Paid",
  },
  {
    id: "TX-10150",
    date: "2024-06-15T09:00:00",
    amount: 250,
    recipient: "The Miller Family",
    fund: "Refugee Winter Relief",
    type: "One-Time",
    method: "Bank account (ACH)",
    status: "Processing",
  },
  {
    id: "TX-9982",
    date: "2024-05-24T10:30:00",
    amount: 100,
    recipient: "The Miller Family",
    fund: null,
    type: "Recurring",
    method: "Card",
    status: "Failed",
  },
];

const historyGiftSchema = z.looseObject({
  ...donorHistoryTransactionSchema.pick({
    id: true,
    date: true,
    dateKind: true,
    amount: true,
    amountCents: true,
    refundedAmount: true,
    refundedAmountCents: true,
    reversedAmountCents: true,
    currency: true,
    statementYear: true,
    purposes: true,
    feeCoverCents: true,
    isAnonymous: true,
    type: true,
    method: true,
    status: true,
  }).shape,
  designation: z.looseObject({
    name: z.string(),
    type: z.enum(["missionary", "fund", "general"]),
    avatarUrl: z.string().nullable(),
  }),
  missionary: z
    .looseObject({
      id: z.string(),
      name: z.string(),
      avatarUrl: z.string().nullable(),
    })
    .nullish(),
  fund: z.looseObject({ id: z.string(), name: z.string() }).nullish(),
  receiptFile: donorHistoryTransactionSchema.shape.receiptFile.nullable(),
});

const historyResponseSchema = z.looseObject({
  portal: z.looseObject({
    donations: z.array(historyGiftSchema),
    donationsComplete: z.boolean().nullish(),
    donationsCutDay: z.string().optional(),
  }),
});

export type DonorPortalHistoryGift = z.output<typeof historyGiftSchema>;

type DonorPortalHistory = z.output<typeof historyResponseSchema>["portal"];

export function toDonorHistoryTransaction(
  donation: DonorPortalHistoryGift,
): DonorHistoryTransaction {
  const missionary = donation.missionary;

  const transaction: DonorHistoryTransaction = {
    id: donation.id,
    date: donation.date,
    amount: donation.amount,
    amountCents: donation.amountCents,
    refundedAmountCents: donation.refundedAmountCents,
    reversedAmountCents: donation.reversedAmountCents,
    refundedAmount:
      donation.refundedAmount ??
      (donation.refundedAmountCents === undefined
        ? undefined
        : donation.refundedAmountCents / 100),
    currency: donation.currency?.trim().toUpperCase(),
    statementYear: donation.statementYear,
    recipient: missionary?.name ?? donation.designation.name,
    recipientAvatar:
      (missionary ? missionary.avatarUrl : donation.designation.avatarUrl) ??
      undefined,
    fund: donation.fund?.name ?? null,
    type: donation.type,
    method: donation.method,
    status: donation.status,
  };

  if (donation.purposes) {
    transaction.purposes = donation.purposes;
    transaction.feeCoverCents = donation.feeCoverCents;

    if (
      donation.purposes.length > 1 &&
      donation.designation.type === "general"
    ) {
      transaction.fund = donation.designation.name;
    }
  }

  if (donation.dateKind) {
    transaction.dateKind = donation.dateKind;
  }

  if (donation.isAnonymous) {
    transaction.isAnonymous = true;
  }

  if (donation.receiptFile) {
    transaction.receiptFile = donation.receiptFile;
  }

  return transaction;
}

export function toDonorHistoryTransactions(portal: DonorPortalHistory) {
  const rows = portal.donations.map(toDonorHistoryTransaction);
  const oldest = rows.at(-1);

  if (oldest && portal.donationsComplete === false) {
    oldest.olderGiftsOmitted = true;

    if (portal.donationsCutDay) {
      oldest.olderGiftsCutDay = portal.donationsCutDay;
    }
  }

  return rows;
}

async function fetchDonorHistoryTransactions(): Promise<
  DonorHistoryTransaction[]
> {
  const response = await ownApiFetch("/api/donor/portal", {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    method: "GET",
  });

  if (!response.ok) {
    throw new Error(`Unable to load donor portal (${response.status})`);
  }

  const payload = historyResponseSchema.parse(await response.json());

  return toDonorHistoryTransactions(payload.portal);
}

export const donorHistoryTransactionsCollection = createCollection(
  queryCollectionOptions({
    id: "donor_history_transactions",
    queryKey: ["donor", "history", "transactions"],
    queryClient: getQueryClient(),
    schema: donorHistoryTransactionSchema,
    getKey: (item) => item.id,
    queryFn: async () => {
      if (process.env.NODE_ENV === "test") {
        return structuredClone(DONOR_HISTORY_TRANSACTIONS_SEED);
      }

      return await fetchDonorHistoryTransactions();
    },
  }),
);
