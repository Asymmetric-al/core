import {
  CONNECT_RESULT_PARAM,
  accountingConnectionAnswerSchema,
  connectResultSchema,
  connectionBegunSchema,
  connectionConfirmedSchema,
} from "@asym/api/admin/accounting/connection-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/connection";

export const CONNECTION_QUERY_KEY = [
  ...ACCOUNTING_QUERY_KEY,
  "connection",
] as const;

export function loadConnection(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(ROUTE, { signal }),
    accountingConnectionAnswerSchema,
    {
      refused: "The connection couldn’t be read.",
      unread: "The connection couldn’t be read.",
    },
  );
}

const post = (route: string, body: Record<string, string>) =>
  ownApiFetch(route, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export function beginConnection(legalEntityId: string) {
  return writeRoute(
    () => post(`${ROUTE}/begin`, { legalEntityId }),
    connectionBegunSchema,
    {
      refused: "QuickBooks didn’t open.",
      unknown: "QuickBooks didn’t open. Nothing was connected. Try again.",
    },
  );
}

export interface ConfirmConnection {
  legalEntityId: string;
  attemptId: string;
}

export function confirmConnection(
  command: ConfirmConnection,
  commandId: string,
) {
  return writeRoute(
    () => post(`${ROUTE}/confirm`, { ...command, commandId }),
    connectionConfirmedSchema,
    {
      refused: "The company wasn’t connected.",
      unknown:
        "We couldn’t tell whether the company was connected. You can try again: it won’t be connected twice.",
    },
  );
}

export function readConnectResult(search: string) {
  const { data } = connectResultSchema.safeParse(
    new URLSearchParams(search).get(CONNECT_RESULT_PARAM),
  );

  return data ?? null;
}
