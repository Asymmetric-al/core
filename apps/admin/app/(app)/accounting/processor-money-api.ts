import { processorMoneyAnswerSchema } from "@asym/api/admin/accounting/processor-money-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import { readRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/processor-money";

const UNREAD = "The money at your payment processor couldn’t be read.";

export const processorMoneyQueryKey = (legalEntityId: string) =>
  [...ACCOUNTING_QUERY_KEY, "processor-money", legalEntityId] as const;

export const loadProcessorMoney = (
  legalEntityId: string,
  signal?: AbortSignal,
) =>
  readRoute(
    () =>
      ownApiFetch(`${ROUTE}?${new URLSearchParams({ legalEntityId })}`, {
        signal,
      }),
    processorMoneyAnswerSchema,
    { refused: UNREAD, unread: UNREAD },
  );
