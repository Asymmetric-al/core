import {
  entryPostedSchema,
  entryPreviewAnswerSchema,
} from "@asym/api/admin/accounting/entries-answer";
import { TRANSFER_BLOCKED } from "@asym/api/admin/accounting/fund-transfers-answer";
import type { AskedTransfer } from "@asym/api/admin/accounting/fund-transfers-answer";
import { ownApiFetch } from "@asym/database/own-api";

import type { EntriesScope } from "./accounting-api";

import { writeRoute } from "@/features/mission-control/route-answer";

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
