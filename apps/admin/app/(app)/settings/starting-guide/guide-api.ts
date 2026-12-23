import {
  guideChangedSchema,
  guideStandingSchema,
  staffGuideAnswerSchema,
} from "@asym/api/starting-guide/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

import type {
  GuideContent,
  GuideStanding,
} from "@asym/api/starting-guide/answer";

export const STARTING_GUIDE_QUERY_KEY = ["admin", "starting-guide"] as const;

const ROUTE = "/api/admin/starting-guide";

const staleSchema = z.object({
  code: z.literal("stale"),
  standing: guideStandingSchema,
});

export type GuideCommand =
  | {
      readonly kind: "save";
      readonly draft: GuideContent;
      readonly expectedRevision: number;
    }
  | { readonly kind: "publish"; readonly expectedRevision: number }
  | { readonly kind: "disable"; readonly releaseNumber: number };

export function loadStartingGuide(signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(ROUTE, { signal }),
    staffGuideAnswerSchema,
    {
      refused: "The starting guide couldn’t be read.",
      unread: "The starting guide couldn’t be read.",
    },
  );
}

export function sendGuideCommand(
  { kind, ...command }: GuideCommand,
  commandId: string,
) {
  const body =
    kind === "save"
      ? { ...command, commandId }
      : { action: kind, ...command, commandId };

  return writeRoute(
    () =>
      ownApiFetch(ROUTE, {
        method: kind === "save" ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    guideChangedSchema,
    {
      refused: "The change wasn’t made.",
      unknown:
        "We couldn’t tell whether the change was made. You can try again: it won’t happen twice.",
    },
  );
}

export function staleStanding(error: Error | null): GuideStanding | null {
  if (!(error instanceof RefusedWriteError)) {
    return null;
  }

  return staleSchema.safeParse(error.payload).data?.standing ?? null;
}

export function isNoAccess(error: Error | null) {
  return (
    error !== null &&
    "status" in error &&
    (error.status === 403 || error.status === 404)
  );
}
