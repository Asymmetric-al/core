import {
  entryPostedSchema,
  entryPreviewAnswerSchema,
} from "@asym/api/admin/accounting/entries-answer";
import {
  TRANSFER_BLOCKED,
  fundLoansAnswerSchema,
  loanRecordedSchema,
} from "@asym/api/admin/accounting/fund-transfers-answer";
import type {
  AskedTransfer,
  OpeningPair,
} from "@asym/api/admin/accounting/fund-transfers-answer";
import { ownApiFetch } from "@asym/database/own-api";

import type { EntriesScope } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/fund-transfers";

const send = (path: string, body: EntriesScope & { commandId?: string }) =>
  ownApiFetch(`${ROUTE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export interface TransferToCheck extends EntriesScope {
  transfer: AskedTransfer;
}

export interface TransferToPost extends TransferToCheck {
  previewSha256: string;
}

export async function checkTransfer(body: TransferToCheck) {
  const failed = "This move couldn’t be checked. Try again.";

  const answer = await writeRoute(
    () => send("/preview", body),
    entryPreviewAnswerSchema,
    { refused: failed, unknown: failed },
  );

  if (answer.state === "blocked") {
    throw new Error(TRANSFER_BLOCKED[answer.reason]);
  }

  return answer.preview;
}

export const postTransfer = (body: TransferToPost, commandId: string) =>
  writeRoute(() => send("", { ...body, commandId }), entryPostedSchema, {
    refused: "Your move wasn’t posted.",
    unknown:
      "We couldn’t tell whether the money was moved. Post it again as it is: it won’t be moved twice. Before you change it, look for it under Entries.",
  });

export const loanAnchor = (id: string) => `loan-${id}`;

export async function loadLoans(legalEntityId: string, signal: AbortSignal) {
  const answer = await readRoute(
    () =>
      ownApiFetch(`${ROUTE}?${new URLSearchParams({ legalEntityId })}`, {
        signal,
      }),
    fundLoansAnswerSchema,
    { refused: "Loans couldn’t be read.", unread: "Loans couldn’t be read." },
  );

  if (answer.state === "blocked") {
    throw new Error(TRANSFER_BLOCKED[answer.reason]);
  }

  return answer;
}

export const recordOpeningLoan = (
  body: EntriesScope & OpeningPair & { openingEntryId: string },
  commandId: string,
) =>
  writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    loanRecordedSchema,
    {
      refused: "The loan couldn’t be matched to the opening.",
      unknown: "Check the amounts still to match before trying again.",
    },
  );
