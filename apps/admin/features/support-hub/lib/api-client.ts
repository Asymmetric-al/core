"use client";

import { SUPPORT_CONVERSATION_TRANSFERRED } from "@asym/api/admin/support-hub/answers";
import { ownApiFetch } from "@asym/database/own-api";
import { toast } from "sonner";
import { z } from "zod";

import type { QueryFunctionContext } from "@tanstack/react-query";

import {
  isUnknownOutcome,
  readRefusalError,
  RefusedWrite,
  unreadAnswer,
  writeRoute,
  writeRouteNoContent,
} from "@/features/mission-control/route-answer";
import type { RouteBody } from "@/features/mission-control/route-answer";

import { SupportWriteHeldError } from "./support-write-held-error";

export { SupportWriteHeldError } from "./support-write-held-error";

export function isSupportWriteHeld(
  error: unknown,
): error is SupportWriteHeldError {
  return error instanceof SupportWriteHeldError;
}

export class SupportApiError extends Error {
  readonly status: number;

  readonly routeAnswered: boolean;

  constructor(
    message: string,
    status: number,
    {
      routeAnswered = false,
      cause,
    }: { routeAnswered?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause });
    this.name = "SupportApiError";
    this.status = status;
    this.routeAnswered = routeAnswered;
  }
}

export function isSupportNotFoundError(cause: unknown): boolean {
  if (cause instanceof SupportApiError) {
    return cause.status === 404 && cause.routeAnswered;
  }

  return (
    cause instanceof RefusedWrite &&
    cause.status === 404 &&
    readRefusalError(cause.payload) !== null
  );
}

export const confirmedSupportTransfer = new Error(
  SUPPORT_CONVERSATION_TRANSFERRED,
);

const conflictRefusal = z.object({
  code: z.string().regex(/^(?:assign|cover_|agent_|inbox_|request_)/),
});

export function readSupportConflict(cause: unknown): string | null {
  const refusal =
    cause instanceof RefusedWrite && cause.status === 409
      ? conflictRefusal.safeParse(cause.payload)
      : null;

  return refusal?.success ? refusal.data.code : null;
}

export function isSupportConflictError(cause: unknown): boolean {
  return readSupportConflict(cause) !== null;
}

export function isSupportTransferredError(cause: unknown): boolean {
  return (
    cause === confirmedSupportTransfer ||
    (cause instanceof SupportApiError &&
      cause.status === 410 &&
      cause.routeAnswered)
  );
}

export function supportWriteFailure(cause: unknown, fallback: string): string {
  return isUnknownOutcome(cause) || cause instanceof RefusedWrite
    ? cause.message
    : fallback;
}

export function toastSupportWriteFailure(cause: unknown, fallback: string) {
  const message = supportWriteFailure(cause, fallback);

  if (isUnknownOutcome(cause)) {
    toast.warning(message);
  } else {
    toast.error(message);
  }
}

export interface SupportReadOutcome {
  readonly isError: boolean;
}

export const supportApiQueryDefaults = {
  staleTime: 15_000,
  gcTime: 5 * 60_000,
  refetchOnWindowFocus: false,
  retry: false,
} as const;

function refusedInboxRead(error: Error | null) {
  return (
    error instanceof SupportApiError &&
    [401, 403, 404, 410].includes(error.status)
  );
}

export const supportInboxRefresh = {
  refetchInterval: ({ state }: { state: { error: Error | null } }) =>
    refusedInboxRead(state.error) ? false : 60_000,
  refetchOnWindowFocus: "always",
  refetchOnReconnect: "always",
} as const;

const UNREAD = unreadAnswer("The Support Hub answer");
const REFUSED = "The Support Hub refused this change.";

type WriteMethod = "POST" | "PATCH" | "DELETE";

export async function supportApiGet<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  signal?: AbortSignal,
): Promise<z.output<Schema>> {
  let response: Response;

  try {
    response = await ownApiFetch(path, {
      headers: { accept: "application/json" },
      signal,
    });
  } catch (error) {
    throw new SupportApiError(UNREAD, 0, { cause: error });
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const said = readRefusalError(payload);
    throw new SupportApiError(
      said ?? `Support Hub request failed with ${response.status}.`,
      response.status,
      { routeAnswered: said !== null },
    );
  }

  const parsed = schema.safeParse(payload);

  if (!parsed.success) {
    throw new SupportApiError(UNREAD, response.status, {
      cause: parsed.error,
    });
  }

  return parsed.data;
}

export async function supportInboxGet<Schema extends z.ZodType>(
  { client, queryKey, signal }: QueryFunctionContext,
  path: string,
  schema: Schema,
): Promise<z.output<Schema>> {
  try {
    return await supportApiGet(path, schema, signal);
  } catch (error) {
    if (!signal.aborted && error instanceof Error && refusedInboxRead(error)) {
      const query = client.getQueryCache().find({ queryKey, exact: true });
      query?.setState({ data: undefined, dataUpdatedAt: 0 });
    }

    throw error;
  }
}

function sendWrite(path: string, method: WriteMethod, body?: RouteBody) {
  return () =>
    ownApiFetch(path, {
      method,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

export function supportApiWrite<Schema extends z.ZodType>(
  path: string,
  method: WriteMethod,
  body: RouteBody,
  schema: Schema,
): Promise<z.output<Schema>> {
  return writeRoute(sendWrite(path, method, body), schema, {
    refused: REFUSED,
    onlyRouteRefuses: true,
  });
}

export function supportApiWriteNoContent(
  path: string,
  method: WriteMethod,
  body?: RouteBody,
): Promise<void> {
  return writeRouteNoContent(sendWrite(path, method, body), {
    refused: REFUSED,
    onlyRouteRefuses: true,
  });
}
