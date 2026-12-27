import {
  ROUTE_REFUSAL_HEADER,
  isRetiredScopeResponse,
} from "@asym/database/request-scope-headers";

import { z } from "zod";

import { IncompleteWriteError } from "./incomplete-write-error";
import { UnknownOutcomeError } from "./unknown-outcome-error";

export { IncompleteWriteError } from "./incomplete-write-error";

export { UnknownOutcomeError } from "./unknown-outcome-error";

export const unreadAnswer = (subject: string) =>
  `${subject} couldn’t be read. Reload the page to try again.`;

export const UNKNOWN_CHANGE =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

export type RouteBody =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly RouteBody[]
  | { readonly [key: string]: RouteBody };

function isRouteBody(value: unknown): value is RouteBody {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isRouteBody);
  }

  return typeof value === "object" && Object.values(value).every(isRouteBody);
}

export async function readRouteBody(response: Response): Promise<RouteBody> {
  const payload: unknown = await response.json().catch(() => null);

  return isRouteBody(payload) ? payload : null;
}

export class RefusedWriteError extends Error {
  override name = "RefusedWriteError";

  readonly status: number;

  readonly payload: RouteBody;

  constructor(message: string, status: number, payload: RouteBody) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

export { RefusedWriteError as RefusedWrite };

export function isUnknownOutcome(error: unknown): error is UnknownOutcomeError {
  return error instanceof UnknownOutcomeError;
}

export function isIncompleteWrite(
  error: unknown,
): error is IncompleteWriteError {
  return error instanceof IncompleteWriteError;
}

const refusalErrorText = z
  .object({ error: z.string() })
  .transform(({ error }) => (error.trim() ? error : null))
  .catch(null);

export const readRefusalError = z
  .function({ input: [z.unknown()], output: z.string().nullable() })
  .implement((payload) => refusalErrorText.parse(payload));

type RefusalReader = (payload: RouteBody) => string | null;

function outcomeUnknown(status: number | undefined, unread: boolean) {
  return status === 408 || unread || (status !== undefined && status >= 500);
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

function isRouteAnswerLike(value: unknown): value is RouteAnswerLike {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const status = "status" in value ? value.status : undefined;
  const headers = "headers" in value ? value.headers : undefined;

  return (
    (status === undefined || typeof status === "number") &&
    (headers === undefined ||
      (typeof headers === "object" &&
        headers !== null &&
        "get" in headers &&
        typeof headers.get === "function"))
  );
}

export const routeRefusal = z
  .function({
    input: [z.custom<RouteAnswerLike>(isRouteAnswerLike), z.unknown()],
    output: z.string().nullable(),
  })
  .implement((answer, payload) =>
    outcomeUnknown(answer.status, payload === null) || !markedByRoute(answer)
      ? null
      : readRefusalError(payload),
  );

export async function readRouteAnswer<Schema extends z.ZodType>(
  response: Response,
  schema: Schema,
  words: { refused: string; unread: string },
  readRefusal: RefusalReader | null = readRefusalError,
): Promise<z.output<Schema>> {
  if (!response.ok) {
    const said = readRefusal?.(await readRouteBody(response));
    throw Object.assign(new Error(said?.trim() ? said : words.refused), {
      status: response.status,
    });
  }

  const parsed = schema.safeParse(await readRouteBody(response));

  if (!parsed.success) {
    throw new Error(words.unread, { cause: parsed.error });
  }

  return parsed.data;
}

export async function readRoute<Schema extends z.ZodType>(
  send: () => Promise<Response>,
  schema: Schema,
  words: { refused: string; unread: string },
  readRefusal: RefusalReader | null = readRefusalError,
): Promise<z.output<Schema>> {
  let response: Response;

  try {
    response = await send();
  } catch (error) {
    throw new Error(words.unread, { cause: error });
  }

  return await readRouteAnswer(response, schema, words, readRefusal);
}

export async function writeRoute<Schema extends z.ZodType>(
  send: () => Promise<Response>,
  schema: Schema,
  words: {
    refused: string;
    unknown?: string;
    incomplete?: (payload: RouteBody) => string | null;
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

  const payload = await readRouteBody(response);

  if (!response.ok) {
    const incomplete = words.incomplete?.(payload);

    if (incomplete) {
      throw new IncompleteWriteError(incomplete);
    }

    if (outcomeUnknown(response.status, payload === null)) {
      throw new UnknownOutcomeError(unknown);
    }

    const said = readRefusal(payload);

    if (
      words.onlyRouteRefuses &&
      (said === null || !markedWriteRefusal(response))
    ) {
      throw new UnknownOutcomeError(unknown);
    }

    throw new RefusedWriteError(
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

  const payload = await readRouteBody(response);

  if (response.ok || outcomeUnknown(response.status, payload === null)) {
    throw new UnknownOutcomeError(unknown);
  }

  const said = readRefusal(payload);

  if (
    words.onlyRouteRefuses &&
    (said === null || !markedWriteRefusal(response))
  ) {
    throw new UnknownOutcomeError(unknown);
  }

  throw new RefusedWriteError(
    said?.trim() ? said : words.refused,
    response.status,
    payload,
  );
}

export async function writeRouteWithRefusal<Schema extends z.ZodType>(
  send: () => Promise<Response>,
  schema: Schema,
  refusal: z.ZodType<{ error: string }>,
  words: { refused: string; unknown?: string },
): Promise<z.output<Schema>> {
  const unknown = words.unknown ?? UNKNOWN_CHANGE;
  let response: Response;

  try {
    response = await send();
  } catch {
    throw new UnknownOutcomeError(unknown);
  }

  const payload = await readRouteBody(response);

  if (!response.ok) {
    if (response.status === 408) {
      throw new UnknownOutcomeError(unknown);
    }

    const refused = refusal.safeParse(payload);

    if (refused.success) {
      throw new RefusedWriteError(
        refused.data.error.trim() ? refused.data.error : words.refused,
        response.status,
        refused.data,
      );
    }

    if (outcomeUnknown(response.status, payload === null)) {
      throw new UnknownOutcomeError(unknown);
    }

    throw new RefusedWriteError(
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

export function isNoAccess(error: Error | null) {
  return (
    error !== null &&
    "status" in error &&
    (error.status === 403 || error.status === 404)
  );
}
