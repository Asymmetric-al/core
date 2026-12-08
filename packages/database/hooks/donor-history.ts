"use client";

import { useLiveQuery } from "@tanstack/react-db";
import { useSyncExternalStore } from "react";

import {
  donorHistoryTransactionsCollection,
  getDonorHistoryDonorName,
  subscribeDonorHistoryDonorName,
} from "../collections/donor-history";

export type { DonorHistoryTransaction } from "../collections/donor-history";

export function useDonorHistoryTransactions() {
  const query = useLiveQuery(donorHistoryTransactionsCollection);
  const syncedDonorName = useSyncExternalStore(
    subscribeDonorHistoryDonorName,
    getDonorHistoryDonorName,
    () => null,
  );
  const donorName =
    query.data?.find((gift) => gift.donorName)?.donorName ?? syncedDonorName;
  return { ...query, donorName };
}
