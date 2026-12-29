"use client";

import { useListLoadOptions } from "@asym/database/load-failure";
import { useQuery } from "@tanstack/react-query";

import { ACCOUNTING_QUERY_KEY, loadAccounting } from "./accounting-api";

export function useAccountingDoorway() {
  return useQuery({
    queryKey: ACCOUNTING_QUERY_KEY,
    queryFn: ({ signal }) => loadAccounting(signal),
    ...useListLoadOptions(ACCOUNTING_QUERY_KEY, 0),
  });
}
