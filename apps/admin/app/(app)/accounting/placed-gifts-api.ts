import {
  placedGiftsAnswerSchema,
  placedGiftsDecidedSchema,
} from "@asym/api/admin/accounting/placed-gifts-answer";
import type { PlacedFund } from "@asym/api/admin/accounting/placed-gifts-answer";
import type { TermsChoices } from "@asym/api/admin/accounting/terms-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/terms/placed";

export type PlacedIn = Pick<PlacedFund, "fundId" | "towardMissionaries">;

export const PLACED_QUERY_KEY = [
  ...ACCOUNTING_QUERY_KEY,
  "placed-gifts",
] as const;

const read = (query: string, signal?: AbortSignal) =>
  readRoute(
    () => ownApiFetch(`${ROUTE}${query}`, { signal }),
    placedGiftsAnswerSchema,
    {
      refused: "The gifts your team placed couldn’t be read.",
      unread: "The gifts your team placed couldn’t be read.",
    },
  );

export const loadPlacedFunds = (signal?: AbortSignal) => read("", signal);

export function loadPlacedLines(
  { fundId, towardMissionaries }: PlacedIn,
  skip: number,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ fundId });

  if (towardMissionaries) {
    query.set("toward", "missionaries");
  }

  if (skip > 0) {
    query.set("skip", String(skip));
  }

  return read(`?${query.toString()}`, signal);
}

export interface DecidePlaced extends TermsChoices {
  legalEntityId: string;
  fundId: string;
  lines: readonly { termsKey: string; expectedVersion: number }[];
  reason: string;
}

export function decidePlacedGifts(command: DecidePlaced, commandId: string) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, commandId }),
      }),
    placedGiftsDecidedSchema,
    {
      refused: "Your decision wasn’t saved.",
      unknown:
        "We couldn’t tell whether your decision was saved. You can try again: it won’t be saved twice.",
    },
  );
}
