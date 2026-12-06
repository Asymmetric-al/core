"use client";
import { ownApiFetch } from "@asym/database/own-api";

import type { z } from "zod";

import {
  readRefusalError,
  RefusedWrite,
  unreadAnswer,
  writeRoute,
  writeRouteNoContent,
} from "@/features/mission-control/route-answer";

export class SupportApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "SupportApiError";
  }
}

export function isSupportNotFoundError(error: unknown): boolean {
  return (
    (error instanceof SupportApiError || error instanceof RefusedWrite) &&
    error.status === 404
  );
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
    throw new SupportApiError(
      readRefusalError(payload) ??
        `Support Hub request failed with ${response.status}.`,
      response.status,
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

export function supportApiWrite<Schema extends z.ZodType>(
  path: string,
  method: WriteMethod,
  body: unknown,
  schema: Schema,
): Promise<z.output<Schema>> {
  return writeRoute(sendWrite(path, method, body), schema, {
    refused: REFUSED,
  });
}

export function supportApiWriteNoContent(
  path: string,
  method: WriteMethod,
  body?: unknown,
): Promise<void> {
  return writeRouteNoContent(sendWrite(path, method, body), {
    refused: REFUSED,
  });
}
