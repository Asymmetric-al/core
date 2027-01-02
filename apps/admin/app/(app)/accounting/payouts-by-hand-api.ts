import { PAYOUT_RELEASE_BLOCKED } from "@asym/api/admin/accounting/payout-releases-answer";
import { payoutPreviewAnswerSchema } from "@asym/api/admin/accounting/payouts-by-hand-answer";
import type { AskedPayout } from "@asym/api/admin/accounting/payouts-by-hand-answer";
import { releaseCreatedSchema } from "@asym/api/admin/accounting/releases-answer";
import { ownApiFetch } from "@asym/database/own-api";

import type { EntriesScope } from "./accounting-api";

import { writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/releases/payouts/by-hand";

export interface PayoutToCheck extends EntriesScope {
  payout: AskedPayout;
}

export interface PayoutToPost extends PayoutToCheck {
  reason: string;
  previewSha256: string;
}

const send = (
  path: string,
  body: PayoutToCheck | (PayoutToPost & { commandId: string }),
) =>
  ownApiFetch(`${ROUTE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export async function checkPayout(body: PayoutToCheck) {
  const failed = "This payout couldn’t be checked. Try again.";

  const answer = await writeRoute(
    () => send("/preview", body),
    payoutPreviewAnswerSchema,
    { refused: failed, unknown: failed },
  );

  if (answer.state === "blocked") {
    throw new Error(PAYOUT_RELEASE_BLOCKED[answer.reason]);
  }

  return answer.preview;
}

export const postPayout = (body: PayoutToPost, commandId: string) =>
  writeRoute(() => send("", { ...body, commandId }), releaseCreatedSchema, {
    refused: "Nothing was posted.",
    unknown:
      "We couldn’t tell whether this was posted. Post it again as it is: it won’t be posted twice.",
  });
