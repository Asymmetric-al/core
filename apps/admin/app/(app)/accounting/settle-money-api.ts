import { releaseCreatedSchema } from "@asym/api/admin/accounting/releases-answer";
import {
  MONEY_BLOCKED,
  moneyPreviewAnswerSchema,
  moneyToSettleAnswerSchema,
} from "@asym/api/admin/accounting/settle-money-answer";
import type { AskedMoney } from "@asym/api/admin/accounting/settle-money-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import type { EntriesScope } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/settle-money";

const UNREAD = "The money that waits for a decision couldn’t be read.";

export interface MoneyToCheck extends EntriesScope {
  money: AskedMoney;
}

export interface MoneyToPost extends MoneyToCheck {
  reason: string;
  previewSha256: string;
}

export const moneyToSettleQueryKey = (legalEntityId: string) =>
  [...ACCOUNTING_QUERY_KEY, "settle-money", legalEntityId] as const;

export const loadMoneyToSettle = (
  legalEntityId: string,
  signal?: AbortSignal,
) =>
  readRoute(
    () =>
      ownApiFetch(`${ROUTE}?${new URLSearchParams({ legalEntityId })}`, {
        signal,
      }),
    moneyToSettleAnswerSchema,
    { refused: UNREAD, unread: UNREAD },
  );

const send = (
  path: string,
  body: MoneyToCheck | (MoneyToPost & { commandId: string }),
) =>
  ownApiFetch(`${ROUTE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export async function checkMoney(body: MoneyToCheck) {
  const failed = "This money couldn’t be checked. Try again.";

  const answer = await writeRoute(
    () => send("/preview", body),
    moneyPreviewAnswerSchema,
    { refused: failed, unknown: failed },
  );

  if (answer.state === "blocked") {
    throw new Error(MONEY_BLOCKED[answer.reason]);
  }

  return answer.preview;
}

export const postMoney = (body: MoneyToPost, commandId: string) =>
  writeRoute(() => send("", { ...body, commandId }), releaseCreatedSchema, {
    refused: "Nothing was posted.",
    unknown:
      "We couldn’t tell whether this was posted. Post it again as it is: it won’t be posted twice.",
  });
