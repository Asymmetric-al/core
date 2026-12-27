import {
  fieldAccountsDoorwayAnswerSchema,
  supportAssignmentCreatedSchema,
  supportAssignmentsAnswerSchema,
} from "@asym/api/field-accounts/answer";
import { ownApiFetch } from "@asym/database/own-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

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

export function isNoAccess(error: Error | null) {
  return (
    error !== null &&
    "status" in error &&
    (error.status === 403 || error.status === 404)
  );
}
