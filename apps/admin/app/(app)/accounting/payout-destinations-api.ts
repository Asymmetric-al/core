import {
  destinationLinkedSchema,
  payoutDestinationsAnswerSchema,
} from "@asym/api/admin/accounting/payout-destinations-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/payout-destinations";

export const destinationsQueryKey = (legalEntityId: string) =>
  [...ACCOUNTING_QUERY_KEY, "payout-destinations", legalEntityId] as const;

export function loadDestinations(legalEntityId: string, signal?: AbortSignal) {
  return readRoute(
    () =>
      ownApiFetch(`${ROUTE}?${new URLSearchParams({ legalEntityId })}`, {
        signal,
      }),
    payoutDestinationsAnswerSchema,
    {
      refused: "The bank accounts of your payouts couldn’t be read.",
      unread: "The bank accounts of your payouts couldn’t be read.",
    },
  );
}

export interface DestinationAsked {
  legalEntityId: string;
  settlementAccountId: string;
  destinationId: string;
  bankAccountId: string | null;
  reason: string;
  expectedRevision: number;
}

export async function linkDestination(
  body: DestinationAsked,
  commandId: string,
) {
  await writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    destinationLinkedSchema,
    {
      refused: "Your change wasn’t saved.",
      unknown:
        "We couldn’t tell whether your change was saved. You can try again: it won’t be saved twice.",
    },
  );
}
