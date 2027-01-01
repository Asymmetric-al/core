import {
  correctionReceiptSchema,
  openingCorrectionsSchema,
} from "@asym/api/field-accounts/opening-corrections/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useQuery } from "@tanstack/react-query";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import { FIELD_ACCOUNTS_QUERY_KEY, isNoAccess } from "../field-accounts-api";

import type { OpeningScope } from "./opening-shadow-api";

const ROUTE = "/api/admin/field-accounts/opening-corrections";
const UNREAD = "Earlier gifts couldn’t be checked.";

export type Correction = OpeningScope & {
  commandId: string;
  giftId: string;
  reviewedSha256: string;
};

export function useEarlierGifts(scope: OpeningScope, after: string | null) {
  return useQuery({
    queryKey: [
      ...FIELD_ACCOUNTS_QUERY_KEY,
      "opening-corrections",
      scope.legalEntityId,
      scope.currency,
      after,
    ],
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams(scope);

      if (after) {
        query.set("after", after);
      }

      try {
        return await readRoute(
          () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
          openingCorrectionsSchema,
          { refused: UNREAD, unread: UNREAD },
        );
      } catch (error) {
        if (error instanceof Error && isNoAccess(error)) {
          return null;
        }

        throw error;
      }
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
}

export const correctOpening = (command: Correction) =>
  writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    correctionReceiptSchema.refine(
      (receipt) => receipt.commandId === command.commandId,
    ),
    { refused: "Review the latest figures." },
  );
