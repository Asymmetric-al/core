import {
  donorTermsAnswerSchema,
  termsDecidedSchema,
} from "@asym/api/admin/accounting/terms-answer";
import type { TermsChoices } from "@asym/api/admin/accounting/terms-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/terms";

export const TERMS_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "terms"] as const;

export function loadDonorTerms(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(ROUTE, { signal }),
    donorTermsAnswerSchema,
    {
      refused: "Your donors’ terms couldn’t be read.",
      unread: "Your donors’ terms couldn’t be read.",
    },
  );
}

export interface DecideTerms extends TermsChoices {
  legalEntityId: string;
  fundId: string;
  termsKey: string;
  expectedVersion: number;
  reason: string;
}

export function decideDonorTerms(command: DecideTerms, commandId: string) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, commandId }),
      }),
    termsDecidedSchema,
    {
      refused: "Your decision wasn’t saved.",
      unknown:
        "We couldn’t tell whether your decision was saved. You can try again: it won’t be saved twice.",
    },
  );
}

const decidedByOthersSchema = z.object({
  code: z.enum(["stale", "semantic_conflict"]),
});

export const isDecidedByOthers = (error: Error) =>
  error instanceof RefusedWriteError &&
  decidedByOthersSchema.safeParse(error.payload).success;
