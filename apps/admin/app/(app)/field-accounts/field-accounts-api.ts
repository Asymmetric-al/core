import {
  fieldAccountsDoorwayAnswerSchema,
  supportAssignmentCreatedSchema,
  supportAssignmentsAnswerSchema,
  supportPeopleAnswerSchema,
  supportPersonSavedSchema,
} from "@asym/api/field-accounts/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

import type { SupportAssociationEndReason } from "@asym/api/field-accounts/answer";

export const FIELD_ACCOUNTS_QUERY_KEY = ["admin", "field-accounts"] as const;

export const DOORWAY_QUERY_KEY = [
  ...FIELD_ACCOUNTS_QUERY_KEY,
  "doorway",
] as const;

export const SUPPORT_ASSIGNMENTS_QUERY_KEY = [
  ...FIELD_ACCOUNTS_QUERY_KEY,
  "support-assignments",
] as const;

const ROUTE = "/api/admin/field-accounts";

const PEOPLE_ROUTE = `${ROUTE}/people`;

const SUPPORT_ASSIGNMENTS_ROUTE = `${ROUTE}/support-assignments`;

export function loadFieldAccounts(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(ROUTE, { signal }),
    fieldAccountsDoorwayAnswerSchema,
    {
      refused: "Field Accounts couldn’t be read.",
      unread: "Field Accounts couldn’t be read.",
    },
  );
}

export function loadSupportAssignments(
  before: string | null,
  signal?: AbortSignal,
) {
  const query = before ? `?${new URLSearchParams({ before })}` : "";

  return readRoute(
    () => ownApiFetch(`${SUPPORT_ASSIGNMENTS_ROUTE}${query}`, { signal }),
    supportAssignmentsAnswerSchema,
    {
      refused: "Support assignments couldn’t be read.",
      unread: "Support assignments couldn’t be read.",
    },
  );
}

export interface CreateSupportAssignment {
  legalEntityId: string;
  label: string;
  currency: string;
  currencyVersion: number;
  confirmCurrency: boolean;
  commandId: string;
}

export function createSupportAssignment(command: CreateSupportAssignment) {
  return writeRoute(
    () =>
      ownApiFetch(SUPPORT_ASSIGNMENTS_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    supportAssignmentCreatedSchema,
    {
      refused: "The support assignment wasn’t created.",
      unknown: "You can try again: it won’t be created twice.",
    },
  );
}

export function supportPeopleQueryKey(supportAssignmentId: string) {
  return [...FIELD_ACCOUNTS_QUERY_KEY, "people", supportAssignmentId] as const;
}

export function loadSupportPeople(
  supportAssignmentId: string,
  before: string | null,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ supportAssignmentId });

  if (before) {
    query.set("before", before);
  }

  return readRoute(
    () => ownApiFetch(`${PEOPLE_ROUTE}?${query}`, { signal }),
    supportPeopleAnswerSchema,
    {
      refused: "The people couldn’t be read.",
      unread: "The people couldn’t be read.",
    },
  );
}

export type SupportPersonChange = { supportAssignmentId: string } & (
  | {
      action: "add";
      workerId: string;
      associate: boolean;
      giveAccess: boolean;
      startsAt?: string | undefined;
    }
  | {
      action: "end_association";
      participantId: string;
      reason: SupportAssociationEndReason;
      endsAt?: string | undefined;
    }
  | { action: "withdraw_access"; membershipId: string }
);

export function saveSupportPerson(
  command: SupportPersonChange & { commandId: string },
) {
  return writeRoute(
    () =>
      ownApiFetch(PEOPLE_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    supportPersonSavedSchema,
    {
      refused: "Nothing was changed.",
      unknown: "You can try again: it won’t be saved twice.",
    },
  );
}

const identityQuestionSchema = z.object({
  code: z.literal("FRESH_PROOF_REQUIRED"),
});

export function asksForIdentity(error: Error | null) {
  return (
    error instanceof RefusedWriteError &&
    identityQuestionSchema.safeParse(error.payload).success
  );
}

export function isNoAccess(error: Error | null) {
  return (
    error !== null &&
    "status" in error &&
    (error.status === 403 || error.status === 404)
  );
}
