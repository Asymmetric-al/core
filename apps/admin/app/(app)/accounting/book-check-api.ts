import {
  bookCheckAnswerSchema,
  bookCheckEndedSchema,
  bookPartCheckedSchema,
} from "@asym/api/admin/accounting/book-check-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/book-check";

export const BOOK_CHECK_QUERY_KEY = [
  ...ACCOUNTING_QUERY_KEY,
  "book-check",
] as const;

export function loadBookCheck(signal?: AbortSignal) {
  const failed = "Whether these books need a check couldn’t be read.";

  return readRoute(
    () => ownApiFetch(ROUTE, { signal }),
    bookCheckAnswerSchema,
    { refused: failed, unread: failed },
  );
}

const posted = (body: string) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body,
});

export interface BookPartAsked {
  legalEntityId: string;
  expectedSequence: number;
  afterEntryId: string | null;
}

export const checkBookPart = (body: BookPartAsked, commandId: string) =>
  writeRoute(
    () =>
      ownApiFetch(
        `${ROUTE}/parts`,
        posted(JSON.stringify({ ...body, commandId })),
      ),
    bookPartCheckedSchema,
    {
      refused: "This part of the check didn’t run.",
      unknown: "This part didn’t finish. What was checked so far is kept.",
    },
  );

export interface BookCheckAsked {
  legalEntityId: string;
  expectedSequence: number;
  resultSha256: string;
  lookedAtMonths: boolean;
  settled: boolean;
  reason: string | null;
}

const endCheck = (
  body: BookCheckAsked,
  commandId: string,
  words: { refused: string; unknown: string },
) =>
  writeRoute(
    () =>
      ownApiFetch(
        `${ROUTE}/confirm`,
        posted(JSON.stringify({ ...body, commandId })),
      ),
    bookCheckEndedSchema,
    words,
  );

export const confirmBookCheck = (body: BookCheckAsked, commandId: string) =>
  endCheck(body, commandId, {
    refused: "The check wasn’t confirmed.",
    unknown:
      "We couldn’t tell whether the check was confirmed. You can try again: it won’t be saved twice.",
  });

const NOT_KEPT = "The result couldn’t be saved. Try again.";

export const keepFailedCheck = (
  body: Pick<
    BookCheckAsked,
    "legalEntityId" | "expectedSequence" | "resultSha256"
  >,
) =>
  endCheck(
    { ...body, lookedAtMonths: false, settled: false, reason: null },
    crypto.randomUUID(),
    { refused: NOT_KEPT, unknown: NOT_KEPT },
  );
