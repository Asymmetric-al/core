import { fieldAccountsDoorwayAnswerSchema } from "@asym/api/field-accounts/answer";
import { ownApiFetch } from "@asym/database/own-api";

import { readRoute } from "@/features/mission-control/route-answer";

export const FIELD_ACCOUNTS_QUERY_KEY = ["admin", "field-accounts"] as const;

export function loadFieldAccounts(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch("/api/admin/field-accounts", { signal }),
    fieldAccountsDoorwayAnswerSchema,
    {
      refused: "Field Accounts couldn’t be read.",
      unread: "Field Accounts couldn’t be read.",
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
