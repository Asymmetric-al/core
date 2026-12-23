import {
  accountingDoorwayAnswerSchema,
  accountingSetupStartedSchema,
  policyConfirmedSchema,
  postingSetupAnswerSchema,
} from "@asym/api/admin/accounting/answer";
import type { PolicyChoices } from "@asym/api/admin/accounting/answer";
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

const POLICY_ROUTE = `${ROUTE}/policy`;

export const policyQueryKey = (choices: PolicyChoices | null) =>
  [...ACCOUNTING_QUERY_KEY, "policy", choices] as const;

export function loadPostingSetup(
  choices: PolicyChoices | null,
  signal?: AbortSignal,
) {
  const query = choices ? `?${new URLSearchParams(choices)}` : "";

  return readRoute(
    () => ownApiFetch(`${POLICY_ROUTE}${query}`, { signal }),
    postingSetupAnswerSchema,
    {
      refused: "The rules for your gifts couldn’t be read.",
      unread: "The rules for your gifts couldn’t be read.",
    },
  );
}

export interface ConfirmPolicy {
  legalEntityId: string;
  choices: PolicyChoices;
  expectedVersion: number;
  contentSha256: string;
  accepted: true;
  reason: string | null;
  commandId: string;
}

export function confirmAccountingPolicy(command: ConfirmPolicy) {
  return writeRoute(
    () =>
      ownApiFetch(POLICY_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    policyConfirmedSchema,
    {
      refused: "The rules weren’t confirmed.",
      unknown:
        "We couldn’t tell whether the rules were confirmed. You can try again: they won’t be confirmed twice.",
    },
  );
}
