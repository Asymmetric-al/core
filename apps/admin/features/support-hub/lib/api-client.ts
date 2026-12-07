"use client";
import { ownApiFetch } from "@asym/database/own-api";
import { toast } from "sonner";

import type { z } from "zod";

import {
  isUnknownOutcome,
  readRefusalError,
  RefusedWrite,
  UNKNOWN_CHANGE,
  UnknownOutcomeError,
  unreadAnswer,
  writeRoute,
  writeRouteNoContent,
} from "@/features/mission-control/route-answer";

export class SupportApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly routeAnswered = false,
  ) {
    super(message);
    this.name = "SupportApiError";
  }
}

export function isSupportNotFoundError(error: unknown): boolean {
  if (error instanceof SupportApiError) {
    return error.status === 404 && error.routeAnswered;
  }
  return (
    error instanceof RefusedWrite &&
    error.status === 404 &&
    readRefusalError(error.payload) !== null
  );
}

export function supportWriteFailure(error: unknown, fallback: string): string {
  return isUnknownOutcome(error) || error instanceof RefusedWrite
    ? error.message
    : fallback;
}

export function toastSupportWriteFailure(error: unknown, fallback: string) {
  const message = supportWriteFailure(error, fallback);
  if (isUnknownOutcome(error)) toast.warning(message);
  else toast.error(message);
}

export const supportApiQueryDefaults = {
  staleTime: 15_000,
  gcTime: 5 * 60_000,
  refetchOnWindowFocus: false,
  retry: false,
} as const;

const UNREAD = unreadAnswer("The Support Hub answer");
const REFUSED = "The Support Hub refused this change.";

type WriteMethod = "POST" | "PATCH" | "DELETE";

export async function supportApiGet<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
): Promise<z.output<Schema>> {
  let response: Response;
  try {
    response = await ownApiFetch(path, {
      headers: { accept: "application/json" },
    });
  } catch {
    throw new SupportApiError(UNREAD, 0);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const said = readRefusalError(payload);
    throw new SupportApiError(
      said ?? `Support Hub request failed with ${response.status}.`,
      response.status,
      said !== null,
    );
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new SupportApiError(UNREAD, response.status);
  return parsed.data;
}

function sendWrite(path: string, method: WriteMethod, body?: unknown) {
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

async function refusedOnlyByRoute<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (error instanceof RefusedWrite && !readRefusalError(error.payload)) {
      throw new UnknownOutcomeError(UNKNOWN_CHANGE);
    }
    throw error;
  }
}

export function supportApiWrite<Schema extends z.ZodType>(
  path: string,
  method: WriteMethod,
  body: unknown,
  schema: Schema,
): Promise<z.output<Schema>> {
  return refusedOnlyByRoute(
    writeRoute(sendWrite(path, method, body), schema, { refused: REFUSED }),
  );
}

export function supportApiWriteNoContent(
  path: string,
  method: WriteMethod,
  body?: unknown,
): Promise<void> {
  return refusedOnlyByRoute(
    writeRouteNoContent(sendWrite(path, method, body), { refused: REFUSED }),
  );
}
