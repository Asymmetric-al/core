"use client";

import { createCollection } from "@tanstack/db";
import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { registerScopedStateCleanup } from "../document-storage-cleanup";
import { getQueryClient } from "../providers/query-client";

// Route-backed transition collection. Donor history needs receipt/payment
// redaction from the donor portal server read model until the live query shape
// can prove equivalent behavior without exposing finance internals.
function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

const donorHistoryTransactionSchema = z.object({
  id: z.string().min(1),
  date: z.string().min(1),
  amount: z.number(),
  amountCents: z.number().optional(),
  refundedAmount: z.number().optional(),
  refundedAmountCents: z.number().optional(),
  reversedAmountCents: z.number().optional(),
  currency: z.string().optional(),
  statementYear: z.number().int().nullable().optional(),
  olderGiftsOmitted: z.boolean().optional(),
  donorName: z.string().optional(),
  /** The missionary the gift supports, or the fund when it has none. */
  recipient: z.string().min(1),
  recipientAvatar: z.string().optional(),
  /** The fund the gift was designated to, when it supports a missionary. */
  fund: z.string().nullable(),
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

export type DonorPortalHistoryGift = {
  id: string;
  date: string;
  amount: number;
  amountCents?: number;
  refundedAmount?: number;
  refundedAmountCents?: number;
  reversedAmountCents?: number;
  currency?: string;
  statementYear?: number | null;
  designation: {
    name: string;
    type: "missionary" | "fund" | "general";
    avatarUrl: string | null;
  };
  missionary: { id: string; name: string; avatarUrl: string | null } | null;
  fund: { id: string; name: string } | null;
  type: "Recurring" | "One-Time";
  method: string;
  status: DonorHistoryTransaction["status"];
  receiptFile?: DonorHistoryTransaction["receiptFile"];
};

type DonorPortalHistory = {
  profile?: { displayName?: string | null };
  donations: DonorPortalHistoryGift[];
  donationsComplete?: boolean;
};

/**
 * One history row: who the gift supports (the missionary, else the fund or
 * general fund) and, separately, the fund a missionary gift went to.
 */
export function toDonorHistoryTransaction(
  donation: DonorPortalHistoryGift,
): DonorHistoryTransaction {
  const missionary = donation.missionary;
  return {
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
    fund: missionary ? (donation.fund?.name ?? null) : null,
    type: donation.type,
    method: donation.method,
    status: donation.status,
    ...(donation.receiptFile ? { receiptFile: donation.receiptFile } : {}),
  };
}

let donorHistoryDonorName: string | null = null;
const donorHistoryDonorNameListeners = new Set<() => void>();

export function getDonorHistoryDonorName(): string | null {
  return donorHistoryDonorName;
}

export function subscribeDonorHistoryDonorName(listener: () => void) {
  donorHistoryDonorNameListeners.add(listener);
  return () => {
    donorHistoryDonorNameListeners.delete(listener);
  };
}

function setDonorHistoryDonorName(name: string | null) {
  if (donorHistoryDonorName === name) return;
  donorHistoryDonorName = name;
  for (const listener of donorHistoryDonorNameListeners) listener();
}

export function resetDonorHistoryDonorName() {
  setDonorHistoryDonorName(null);
}

registerScopedStateCleanup(resetDonorHistoryDonorName);

export function toDonorHistoryTransactions(portal: DonorPortalHistory) {
  const displayName = portal.profile?.displayName?.trim() || null;
  if (portal.profile !== undefined) setDonorHistoryDonorName(displayName);
  const rows = portal.donations.map(toDonorHistoryTransaction);
  const first = rows[0];
  if (first && displayName) first.donorName = displayName;
  const oldest = rows.at(-1);
  if (oldest && portal.donationsComplete === false) {
    oldest.olderGiftsOmitted = true;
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

  const payload = (await response.json()) as { portal: DonorPortalHistory };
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
        return cloneValue(DONOR_HISTORY_TRANSACTIONS_SEED);
      }

      return fetchDonorHistoryTransactions();
    },
  }),
);
