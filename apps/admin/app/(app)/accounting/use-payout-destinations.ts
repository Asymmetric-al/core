import { useQuery } from "@tanstack/react-query";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  destinationsQueryKey,
  linkDestination,
  loadDestinations,
} from "./payout-destinations-api";
import { useChange } from "./use-change";

import { DESTINATION_CHANGED } from "@asym/api/admin/accounting/payout-destinations-answer";
import type {
  PayoutDestinations,
  PayoutDestinationsAnswer,
} from "@asym/api/admin/accounting/payout-destinations-answer";
import type { DestinationAsked } from "./payout-destinations-api";
import type { ChangeRules, Fate } from "./use-change";

export function usePayoutDestinations(legalEntityId: string) {
  const { data, isError, refetch } = useQuery({
    queryKey: destinationsQueryKey(legalEntityId),
    queryFn: ({ signal }) => loadDestinations(legalEntityId, signal),
    retry: false,
  });

  return {
    found: data?.state === "found" ? data.found : null,
    failed: isError,
    retry: () => runDetached(refetch()),
  };
}

export const sameDestination = (
  one: Pick<DestinationAsked, "settlementAccountId" | "destinationId">,
  other: Pick<DestinationAsked, "settlementAccountId" | "destinationId">,
) =>
  one.settlementAccountId === other.settlementAccountId &&
  one.destinationId === other.destinationId;

function fateIn(
  asked: DestinationAsked,
  { destinations }: PayoutDestinations,
): Fate {
  const now = destinations.find((one) => sameDestination(one, asked));

  if (!now || now.revision <= asked.expectedRevision) {
    return "unknown";
  }

  return now.revision === asked.expectedRevision + 1 &&
    now.bankAccountId === asked.bankAccountId
    ? "stored"
    : "overtaken";
}

const rulesFor = (
  legalEntityId: string,
): ChangeRules<DestinationAsked, PayoutDestinations> => ({
  send: linkDestination,
  latest: (queryClient) => {
    const latest = queryClient.getQueryData<PayoutDestinationsAnswer>(
      destinationsQueryKey(legalEntityId),
    );

    return latest?.state === "found" ? latest.found : null;
  },
  fateOf: ({ change }, shown) => fateIn(change, shown),
  titlesOf: () => ({
    refused: "The bank account wasn’t saved",
    lost: "The bank account isn’t confirmed",
    saved: "The bank account was saved",
  }),
  overtaken: DESTINATION_CHANGED,
});

export const useDestinationChange = (
  shown: PayoutDestinations,
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) => useChange(rulesFor(shown.legalEntityId), shown, heading, close);
