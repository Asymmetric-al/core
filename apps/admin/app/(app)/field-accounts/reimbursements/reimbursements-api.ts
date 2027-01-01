import {
  packageSavedSchema,
  paymentSavedSchema,
  reimbursementPackagesAnswerSchema,
  reimbursementsAnswerSchema,
} from "@asym/api/field-accounts/reimbursements/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";
import { useSavingOnce } from "../saving";

import type { Command } from "../saving";

import type {
  HandoffMethod,
  ReimbursementSection,
} from "@asym/api/field-accounts/reimbursements/answer";

const ROUTE = "/api/admin/field-accounts/reimbursements";

const PACKAGES_ROUTE = `${ROUTE}/packages`;

export const REIMBURSEMENTS_QUERY_KEY = [
  ...FIELD_ACCOUNTS_QUERY_KEY,
  "reimbursements",
] as const;

const FIRST_PAGE: string | null = null;

type PageContext = QueryFunctionContext<QueryKey, string | null>;

const readAmounts = async (query: URLSearchParams, signal: AbortSignal) =>
  await readRoute(
    () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
    reimbursementsAnswerSchema,
    {
      refused: "The reimbursements couldn’t be read.",
      unread: "The reimbursements couldn’t be read.",
    },
  );

const FRESH = {
  gcTime: 0,
  retry: false,
  staleTime: 0,
  refetchOnWindowFocus: true,
} as const;

export function useReimbursements(section: ReimbursementSection) {
  return useInfiniteQuery({
    queryKey: [...REIMBURSEMENTS_QUERY_KEY, section],
    initialPageParam: FIRST_PAGE,
    queryFn: ({ pageParam, signal }: PageContext) => {
      const query = new URLSearchParams({ section });

      if (pageParam) {
        query.set("before", pageParam);
      }

      return readAmounts(query, signal);
    },
    getNextPageParam: (page) =>
      page.hasMore ? page.amounts.at(-1)?.amountId : undefined,
    ...FRESH,
  });
}

export function useAmountsPaidWith(amountId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...FIELD_ACCOUNTS_QUERY_KEY, "amounts-paid-with", amountId],
    queryFn: ({ signal }) =>
      readAmounts(new URLSearchParams({ with: amountId }), signal),
    enabled,
    ...FRESH,
    refetchOnMount: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
}

export function usePaymentPackages() {
  return useInfiniteQuery({
    queryKey: [...REIMBURSEMENTS_QUERY_KEY, "packages"],
    initialPageParam: FIRST_PAGE,
    queryFn: ({ pageParam, signal }: PageContext) => {
      const query = pageParam
        ? `?${new URLSearchParams({ before: pageParam })}`
        : "";

      return readRoute(
        () => ownApiFetch(`${PACKAGES_ROUTE}${query}`, { signal }),
        reimbursementPackagesAnswerSchema,
        {
          refused: "The payment packages couldn’t be read.",
          unread: "The payment packages couldn’t be read.",
        },
      );
    },
    getNextPageParam: (page) =>
      page.hasMore ? page.packages.at(-1)?.packageId : undefined,
    ...FRESH,
  });
}

export const packageFilePath = (packageId: string) =>
  `${PACKAGES_ROUTE}/download?${new URLSearchParams({ packageId })}`;

export type PackageChoice = { legalEntityId: string; amountIds: string[] };

export type Handoff = {
  packageId: string;
  handedTo: string;
  method: HandoffMethod;
  handedOn: string;
  reference: string | null;
};

type PaidAmounts = {
  amounts: { amountId: string; amountMinor: number }[];
  happenedOn: string;
  reference: string;
};

export type PaymentChange =
  | ({ kind: "payment"; overpaidMinor: number } & PaidAmounts)
  | ({ kind: "return"; recordId: string } & PaidAmounts)
  | { kind: "correction"; recordId: string };

const WORDS = {
  refused: "Nothing was saved.",
  unknown: "You can try again: it won’t be saved twice.",
};

const post = (
  path: string,
  command: (PackageChoice | Handoff | PaymentChange) & Command,
) =>
  ownApiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });

export const preparePackage = (command: PackageChoice & Command) =>
  writeRoute(() => post(PACKAGES_ROUTE, command), packageSavedSchema, WORDS);

export const recordHandoff = (command: Handoff & Command) =>
  writeRoute(
    () => post(`${PACKAGES_ROUTE}/release`, command),
    packageSavedSchema,
    WORDS,
  );

export const recordPayment = (command: PaymentChange & Command) =>
  writeRoute(() => post(ROUTE, command), paymentSavedSchema, WORDS);

export function useSaving<Change extends object, Saved>(
  save: (command: Change & Command) => Promise<Saved>,
) {
  return useSavingOnce(save, REIMBURSEMENTS_QUERY_KEY);
}
