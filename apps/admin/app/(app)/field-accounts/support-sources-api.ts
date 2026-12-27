import {
  supportSourcesAnswerSchema,
  supportSourcesSavedSchema,
} from "@asym/api/field-accounts/support-source-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

import type { SupportSource } from "@asym/api/field-accounts/support-source-answer";

export type SourceRef = Pick<SupportSource, "kind" | "id">;

export interface SourcesAsked {
  legalEntityId: string;
  list: "assignment" | "uncounted" | "all";
  supportAssignmentId?: string;
  search?: string;
}

const ROUTE = "/api/admin/field-accounts/support-sources";

export function loadSupportSources(
  asked: SourcesAsked,
  after: SourceRef | null,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ ...asked });

  if (after) {
    query.set("afterKind", after.kind);
    query.set("afterId", after.id);
  }

  return readRoute(
    () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
    supportSourcesAnswerSchema,
    {
      refused: "Missionaries and funds couldn’t be read.",
      unread: "Missionaries and funds couldn’t be read.",
    },
  );
}

export interface SetSupportSources {
  legalEntityId: string;
  supportAssignmentId: string | null;
  sources: (SourceRef & { version: number })[];
  commandId: string;
}

const staleSchema = z.object({ code: z.literal("stale") });

export const isStale = (failure: Error) =>
  failure instanceof RefusedWriteError &&
  staleSchema.safeParse(failure.payload).success;

export function setSupportSources(command: SetSupportSources) {
  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    supportSourcesSavedSchema,
    {
      refused: "Nothing was saved.",
      unknown: "You can try again: it won’t be saved twice.",
    },
  );
}
