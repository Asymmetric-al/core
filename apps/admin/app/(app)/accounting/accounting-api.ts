import {
  accountingDoorwayAnswerSchema,
  accountingSetupStartedSchema,
} from "@asym/api/admin/accounting/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

export const ACCOUNTING_QUERY_KEY = ["admin", "accounting"] as const;

const staleSchema = z.object({ code: z.literal("stale") });

const ROUTE = "/api/admin/accounting";

export function loadAccounting(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(ROUTE, { signal }),
    accountingDoorwayAnswerSchema,
    {
      refused: "Accounting couldn’t be read.",
      unread: "Accounting couldn’t be read.",
    },
  );
}

export interface StartSetup {
  legalEntityId: string;
  expectedRevision: number;
  commandId: string;
}

export function startAccountingSetup(command: StartSetup) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    accountingSetupStartedSchema,
    {
      refused: "Accounting setup couldn’t start.",
      unknown:
        "We couldn’t tell whether setup started. You can try again: it won’t start twice.",
    },
  );
}

export function isAlreadyStarted(error: Error | null) {
  return (
    error instanceof RefusedWriteError &&
    staleSchema.safeParse(error.payload).success
  );
}

export function isNoAccess(error: Error | null) {
  return (
    error !== null &&
    "status" in error &&
    (error.status === 403 || error.status === 404)
  );
}
