import {
  fundMappingAnswerSchema,
  mappingActivatedSchema,
} from "@asym/api/admin/accounting/mapping-answer";
import type { MappingChange } from "@asym/api/admin/accounting/mapping-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/mapping";

export const MAPPING_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "mapping"] as const;

export function loadFundMapping(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(ROUTE, { signal }),
    fundMappingAnswerSchema,
    {
      refused: "The funds for your missionaries couldn’t be read.",
      unread: "The funds for your missionaries couldn’t be read.",
    },
  );
}

export interface UseMapping {
  legalEntityId: string;
  expectedVersion: number;
  changes: MappingChange[];
  reason: string | null;
}

export function activateFundMapping(command: UseMapping, commandId: string) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, commandId }),
      }),
    mappingActivatedSchema,
    {
      refused: "Your mapping wasn’t used.",
      unknown:
        "We couldn’t tell whether your mapping was used. You can try again: it won’t be used twice.",
    },
  );
}
