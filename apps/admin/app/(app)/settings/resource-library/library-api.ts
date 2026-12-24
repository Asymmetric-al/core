import {
  resourceChangedSchema,
  resourceSavedSchema,
  resourceStandingSchema,
  staffResourceAnswerSchema,
  staffResourcesAnswerSchema,
} from "@asym/api/resource-library/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

import type {
  ResourceDraft,
  ResourceStanding,
} from "@asym/api/resource-library/answer";

export const RESOURCES_QUERY_KEY = ["admin", "resource-library"] as const;

const ROUTE = "/api/admin/resource-library";

const UNREAD = {
  refused: "The resource library couldn’t be read.",
  unread: "The resource library couldn’t be read.",
};

const CHANGE = {
  refused: "The change wasn’t made.",
  unknown:
    "We couldn’t tell whether the change was made. You can try again: it won’t happen twice.",
};

const changedElsewhereSchema = z.object({
  code: z.enum(["stale", "not_published"]),
  standing: resourceStandingSchema,
});

const linkRefusedSchema = z.object({ code: z.literal("link_not_allowed") });

export type OfferCommand =
  | {
      readonly action: "publish";
      readonly expectedRevision: number;
      readonly accessibleConfirmed: true;
      readonly sharingConfirmed: true;
    }
  | { readonly action: "withdraw" };

export interface SaveCommand {
  readonly draft: ResourceDraft;
  readonly expectedRevision: number;
}

export const listAddress = (path: string, q: string, after: string) => {
  const query = new URLSearchParams();

  if (q) {
    query.set("q", q);
  }

  if (after) {
    query.set("after", after);
  }

  return query.size > 0 ? `${path}?${query}` : path;
};

export function loadResources(q: string, after: string, signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(listAddress(ROUTE, q, after), { signal }),
    staffResourcesAnswerSchema,
    UNREAD,
  );
}

const routeOf = (resourceId: string) =>
  `${ROUTE}/${encodeURIComponent(resourceId)}`;

export function loadResource(resourceId: string, signal?: AbortSignal) {
  return readRoute(
    () => ownApiFetch(routeOf(resourceId), { signal }),
    staffResourceAnswerSchema,
    UNREAD,
  );
}

function send(
  resourceId: string,
  method: "PUT" | "POST",
  body: (SaveCommand | OfferCommand) & { readonly commandId: string },
) {
  return ownApiFetch(routeOf(resourceId), {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function sendDraft(
  resourceId: string,
  command: SaveCommand,
  commandId: string,
) {
  return writeRoute(
    () => send(resourceId, "PUT", { ...command, commandId }),
    resourceSavedSchema,
    CHANGE,
  );
}

export function sendOffer(
  resourceId: string,
  command: OfferCommand,
  commandId: string,
) {
  return writeRoute(
    () => send(resourceId, "POST", { ...command, commandId }),
    resourceChangedSchema,
    CHANGE,
  );
}

export function standingElsewhere(
  error: Error | null,
): ResourceStanding | null {
  return error instanceof RefusedWriteError
    ? (changedElsewhereSchema.safeParse(error.payload).data?.standing ?? null)
    : null;
}

export const isLinkRefused = (error: Error | null) =>
  error instanceof RefusedWriteError &&
  linkRefusedSchema.safeParse(error.payload).success;
