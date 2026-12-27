import {
  CONNECT_PROVIDER_PARAM,
  CONNECT_RESULT_PARAM,
  accountingConnectionAnswerSchema,
  connectResultSchema,
  connectionBegunSchema,
  connectionConfirmedSchema,
  connectionProviderSchema,
} from "@asym/api/admin/accounting/connection-answer";
import type {
  CompanyChoice,
  ConnectResult,
  ConnectionProvider,
} from "@asym/api/admin/accounting/connection-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";
import { PROVIDER_WORDS } from "./connection-words";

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

export interface BeginConnection {
  legalEntityId: string;
  provider: ConnectionProvider;
}

export function beginConnection({ legalEntityId, provider }: BeginConnection) {
  const { place } = PROVIDER_WORDS[provider];

  return writeRoute(
    () => post(`${ROUTE}/begin`, { legalEntityId, provider }),
    connectionBegunSchema,
    {
      refused: `${place} didn’t open.`,
      unknown: `${place} didn’t open. Nothing was connected. Try again.`,
    },
  );
}

export type ReviewedCompany = Omit<
  CompanyChoice["companies"][number],
  "candidateId"
> & { candidateId?: string };

export interface ConfirmConnection {
  legalEntityId: string;
  provider: ConnectionProvider;
  attemptId: string;
  company: ReviewedCompany;
}

export function confirmConnection(
  { legalEntityId, provider, attemptId, company }: ConfirmConnection,
  commandId: string,
) {
  const { company: what } = PROVIDER_WORDS[provider];
  const command = { legalEntityId, provider, attemptId, commandId };
  const { candidateId } = company;

  return writeRoute(
    () =>
      post(
        `${ROUTE}/confirm`,
        candidateId ? { ...command, candidateId } : command,
      ),
    connectionConfirmedSchema,
    {
      refused: `The ${what} wasn’t connected.`,
      unknown: `We couldn’t tell whether the ${what} was connected. You can try again: it won’t be connected twice.`,
    },
  );
}

export interface ConnectReturn {
  result: ConnectResult;
  provider: ConnectionProvider;
}

export function readConnectReturn(search: string): ConnectReturn | null {
  const params = new URLSearchParams(search);

  const { data: result } = connectResultSchema.safeParse(
    params.get(CONNECT_RESULT_PARAM),
  );

  const { data: provider = "quickbooks_online" } =
    connectionProviderSchema.safeParse(params.get(CONNECT_PROVIDER_PARAM));

  return result ? { result, provider } : null;
}
