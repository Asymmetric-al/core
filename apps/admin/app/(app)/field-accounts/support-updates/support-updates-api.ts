import {
  supportUpdatesAnswerSchema,
  supportUpdatesSavedSchema,
} from "@asym/api/field-accounts/support-updates/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { queryOptions } from "@tanstack/react-query";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import type { SupportUpdates } from "@asym/api/field-accounts/support-updates/answer";

const ROUTE = "/api/admin/field-accounts/support-updates";

export const supportUpdatesQuery = (supportAssignmentId: string) =>
  queryOptions({
    queryKey: [
      ...FIELD_ACCOUNTS_QUERY_KEY,
      "support-updates",
      supportAssignmentId,
    ],
    queryFn: ({ signal }) =>
      readRoute(
        () =>
          ownApiFetch(
            `${ROUTE}?${new URLSearchParams({ supportAssignmentId })}`,
            { signal },
          ),
        supportUpdatesAnswerSchema,
        {
          refused: "The updates people get couldn’t be read.",
          unread: "The updates people get couldn’t be read.",
        },
      ),
    gcTime: 0,
    retry: false,
  });

export interface SaveSupportUpdates {
  supportAssignmentId: string;
  membershipId: string;
  expectedVersion: number;
  updates: SupportUpdates;
  commandId: string;
}

export function saveSupportUpdates(command: SaveSupportUpdates) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    supportUpdatesSavedSchema,
    {
      refused: "Nothing was changed.",
      unknown: "You can try again: it won’t be saved twice.",
    },
  );
}
