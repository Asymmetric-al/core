import {
  ROUTE_REFUSAL_HEADER,
  isRetiredScopeResponse,
} from "@asym/database/request-scope-headers";

import type { z } from "zod";

export const unreadAnswer = (subject: string) =>
  `${subject} couldn’t be read. Reload the page to try again.`;

export const UNKNOWN_CHANGE =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

export class UnknownOutcomeError extends Error {
  override readonly name = "UnknownOutcomeError";
}

export class RefusedWrite extends Error {
  override name = "RefusedWrite";

  constructor(
    message: string,
    readonly status: number,
    readonly payload: unknown,
  ) {
    super(message);
  }
}

export class IncompleteWriteError extends Error {
  override readonly name = "IncompleteWriteError";
}

export function isUnknownOutcome(error: unknown): error is UnknownOutcomeError {
  return error instanceof UnknownOutcomeError;
}

export function isIncompleteWrite(
  error: unknown,
): error is IncompleteWriteError {
  return error instanceof IncompleteWriteError;
}

export function readRefusalError(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const { error } = payload as { error?: unknown };

  return typeof error === "string" && error.trim() ? error : null;
}

type RefusalReader = (payload: unknown) => string | null;

function outcomeUnknown(status: number | undefined, payload: unknown) {
  return (
    status === 408 ||
    payload === null ||
    (status !== undefined && status >= 500)
  );
}

interface RouteAnswerLike {
  status?: number;
  headers?: { get: (name: string) => string | null };
}

function markedByRoute(answer: RouteAnswerLike) {
  return answer.headers?.get(ROUTE_REFUSAL_HEADER) === "1";
}

function markedWriteRefusal(answer: Response) {
  return markedByRoute(answer) || isRetiredScopeResponse(answer);
}

export function routeRefusal(
  answer: RouteAnswerLike,
  payload: unknown,
): string | null {
  return outcomeUnknown(answer.status, payload) || !markedByRoute(answer)
    ? null
    : readRefusalError(payload);
}

export async function readRouteAnswer<Schema extends z.ZodType>(
  response: Response,
  schema: Schema,
  words: { refused: string; unread: string },
  readRefusal: RefusalReader = readRefusalError,
): Promise<z.output<Schema>> {
  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const said = readRefusal(payload);
    throw new Error(said?.trim() ? said : words.refused);
  }

  const parsed = schema.safeParse(payload);

  if (!parsed.success) {
    throw new Error(words.unread);
  }

  return parsed.data;
}

export async function readRoute<Schema extends z.ZodType>(
  send: () => Promise<Response>,
  schema: Schema,
  words: { refused: string; unread: string },
  readRefusal: RefusalReader = readRefusalError,
): Promise<z.output<Schema>> {
  let response: Response;

  try {
    response = await send();
  } catch {
    throw new Error(words.unread);
  }

  return await readRouteAnswer(response, schema, words, readRefusal);
}

export async function writeRoute<Schema extends z.ZodType>(
  send: () => Promise<Response>,
  schema: Schema,
  words: {
    refused: string;
    unknown?: string;
    incomplete?: (payload: unknown) => string | null;
    onlyRouteRefuses?: boolean;
  },
  readRefusal: RefusalReader = readRefusalError,
): Promise<z.output<Schema>> {
  const unknown = words.unknown ?? UNKNOWN_CHANGE;
  let response: Response;

  try {
    response = await send();
  } catch {
    throw new UnknownOutcomeError(unknown);
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const incomplete = words.incomplete?.(payload);

    if (incomplete) {
      throw new IncompleteWriteError(incomplete);
    }

    if (outcomeUnknown(response.status, payload)) {
      throw new UnknownOutcomeError(unknown);
    }

    const said = readRefusal(payload);

    if (
      words.onlyRouteRefuses &&
      (said === null || !markedWriteRefusal(response))
    ) {
      throw new UnknownOutcomeError(unknown);
    }

    throw new RefusedWrite(
      said?.trim() ? said : words.refused,
      response.status,
      payload,
    );
  }

  const parsed = schema.safeParse(payload);

  if (!parsed.success) {
    throw new UnknownOutcomeError(unknown);
  }

  return parsed.data;
}

export async function writeRouteNoContent(
  send: () => Promise<Response>,
  words: { refused: string; unknown?: string; onlyRouteRefuses?: boolean },
  readRefusal: RefusalReader = readRefusalError,
): Promise<void> {
  const unknown = words.unknown ?? UNKNOWN_CHANGE;
  let response: Response;

  try {
    response = await send();
  } catch {
    throw new UnknownOutcomeError(unknown);
  }

  if (response.status === 204) {
    return;
  }

  const payload: unknown = await response.json().catch(() => null);

  if (response.ok || outcomeUnknown(response.status, payload)) {
    throw new UnknownOutcomeError(unknown);
  }

  const said = readRefusal(payload);

  if (
    words.onlyRouteRefuses &&
    (said === null || !markedWriteRefusal(response))
  ) {
    throw new UnknownOutcomeError(unknown);
  }

  throw new RefusedWrite(
    said?.trim() ? said : words.refused,
    response.status,
    payload,
  );
}

export async function writeRouteWithRefusal<
  Schema extends z.ZodType,
  Refusal extends z.ZodType<{ error: string }>,
>(
  send: () => Promise<Response>,
  schema: Schema,
  refusal: Refusal,
  words: { refused: string; unknown?: string },
): Promise<z.output<Schema>> {
  const unknown = words.unknown ?? UNKNOWN_CHANGE;
  let response: Response;

  try {
    response = await send();
  } catch {
    throw new UnknownOutcomeError(unknown);
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    if (response.status === 408) {
      throw new UnknownOutcomeError(unknown);
    }

    const refused = refusal.safeParse(payload);

    if (refused.success) {
      throw new RefusedWrite(
        refused.data.error.trim() ? refused.data.error : words.refused,
        response.status,
        refused.data,
      );
    }

    if (outcomeUnknown(response.status, payload)) {
      throw new UnknownOutcomeError(unknown);
    }

    throw new RefusedWrite(
      readRefusalError(payload) ?? words.refused,
      response.status,
      payload,
    );
  }

  const parsed = schema.safeParse(payload);

  if (!parsed.success) {
    throw new UnknownOutcomeError(unknown);
  }

  return parsed.data;
}
