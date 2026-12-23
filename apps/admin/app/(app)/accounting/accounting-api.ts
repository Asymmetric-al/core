import {
  accountingBooksAnswerSchema,
  accountingDoorwayAnswerSchema,
  accountingSetupStartedSchema,
  booksChangedSchema,
  policyConfirmedSchema,
  postingSetupAnswerSchema,
} from "@asym/api/admin/accounting/answer";
import type {
  BooksAnswers,
  PolicyChoices,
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

const codedSchema = z.object({ code: z.string() });

export function isNotAllowed(error: Error) {
  return (
    error instanceof RefusedWriteError &&
    error.status === 403 &&
    !codedSchema.safeParse(error.payload).success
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

const BOOKS_ROUTE = `${ROUTE}/books`;

export const BOOKS_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "books"] as const;

export function loadBooks(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(BOOKS_ROUTE, { signal }),
    accountingBooksAnswerSchema,
    {
      refused: "Where your books are kept couldn’t be read.",
      unread: "Where your books are kept couldn’t be read.",
    },
  );
}

export type BooksChange =
  | {
      action: "prepare";
      body: {
        legalEntityId: string;
        answers: BooksAnswers;
        expectedPreparation: number;
        attested: true;
        attestationSha256: string;
      };
    }
  | {
      action: "abandon";
      body: { legalEntityId: string; preparation: number; reason: string };
    }
  | {
      action: "approve";
      body: {
        legalEntityId: string;
        preparation: number;
        contentSha256: string;
        accepted: true;
        reason: string;
      };
    };

const BOOKS_CHANGES: Record<
  BooksChange["action"],
  { route: string; refused: string; unknown: string }
> = {
  prepare: {
    route: BOOKS_ROUTE,
    refused: "Your preparation wasn’t saved.",
    unknown:
      "We couldn’t tell whether the preparation was saved. You can try again: it won’t be saved twice.",
  },
  abandon: {
    route: `${BOOKS_ROUTE}/abandon`,
    refused: "Your request to abandon it wasn’t used.",
    unknown:
      "We couldn’t tell whether the preparation was abandoned. You can try again: it won’t be abandoned twice.",
  },
  approve: {
    route: `${BOOKS_ROUTE}/approve`,
    refused: "Your approval wasn’t used.",
    unknown:
      "We couldn’t tell whether the books started. You can try again: they won’t start twice.",
  },
};

export function changeBooks({ action, body }: BooksChange, commandId: string) {
  const { route, refused, unknown } = BOOKS_CHANGES[action];

  return writeRoute(
    () =>
      ownApiFetch(route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, commandId }),
      }),
    booksChangedSchema,
    { refused, unknown },
  );
}
