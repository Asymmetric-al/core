import {
  mutationMediaType,
  UNSUPPORTED_MUTATION_TYPE,
} from "@asym/auth/request-headers";
import { SCOPE_REFUSED_HEADER } from "@asym/database/request-scope-headers";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import type { Json } from "@asym/database/types";
import {
  WORKER_RECORD_CHANGED,
  WORKER_RECORD_CHANGED_MESSAGE,
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "@asym/database/worker-record-state";
import { NextResponse } from "next/server";
import { ZodError } from "zod";

import { ApiHttpError } from "./api-http-error";
import type { SafeOutcome } from "./api-http-error";
import { readCappedBody } from "./capped-body";
import { isObjectValue, isText } from "./json-coerce";

export const WORKER_RECORD_NOT_SET_UP_HINT = "worker_record_not_set_up";
const SESSION_UNAVAILABLE = "SESSION_UNAVAILABLE";
const SESSION_UNAVAILABLE_MESSAGE = "Session verification is unavailable.";
export const WORKER_RECORD_CHANGED_HINT = "worker_record_changed";

// Browser-safe modules import the class from "./api-http-error" directly;
// this re-export keeps the server-side import surface unchanged.
export { ApiHttpError } from "./api-http-error";

export class ApiResponseContractError extends ApiHttpError {
  override readonly name = "ApiResponseContractError";
}

interface DatabaseErrors {
  readonly [code: string]:
    | { status: 400 | 403 | 404 | 409; message: string }
    | undefined;
}

interface FallbackMessages {
  readonly [status: number]: string | undefined;
}

const DATABASE_ERROR_BY_CODE: DatabaseErrors = {
  "22P02": { status: 400, message: "Invalid request." },
  // foreign_key_violation
  "23503": { status: 409, message: "Conflict with an existing record." },
  // unique_violation
  "23505": { status: 409, message: "Conflict with an existing record." },
  // insufficient_privilege
  "42501": {
    status: 403,
    message: "You do not have permission to perform this action.",
  },
  PGRST116: { status: 404, message: "Record not found." },
};

const SAFE_MESSAGE_BY_STATUS: FallbackMessages = {
  400: "Invalid request.",
  401: "Unauthorized",
  403: "You do not have permission to perform this action.",
  404: "Record not found.",
  409: "Conflict with an existing record.",
  422: "Invalid request.",
  429: "Too many requests.",
};

const SAFE_ERROR_NAME_PATTERN =
  /^(?:Type|Range|Reference|Syntax|Aggregate|ApiHttp|ApiResponseContract)?Error$/;

const SAFE_ERROR_CODE_PATTERN =
  /^(?:[0-9A-Z]{5}|PGRST\d{3}|E(?:CONNRESET|CONNREFUSED|TIMEDOUT))$/;

/**
 * The shared JSON reader, and the second line behind the proxy (F13, fix
 * check G1). The proxy judges a write by its headers alone and forwards one
 * with no type and no framing as empty; over HTTP/2 or HTTP/3 a body needs no
 * length header, so one may still arrive. This reader decides by the bytes it
 * reads: a non-empty body whose media type is not JSON gets the proxy's 415.
 * An empty body is what it always was here: invalid JSON (400).
 */
export async function ensureJsonBody(
  request: Request,
  { maxBytes }: { maxBytes?: number } = {},
): Promise<Json> {
  let text = "";

  if (
    mutationMediaType(request) === "application/json" &&
    maxBytes !== undefined
  ) {
    const body = await readCappedBody(request, {
      maxBytes,
      tooLarge: "This is too large to send.",
      unreadable: "Invalid JSON body",
    });

    text = new TextDecoder().decode(body);
  } else if (mutationMediaType(request) === "application/json") {
    // No size limit for an accepted JSON body here: the platform's own
    // request limit bounds it, and a product limit is a decision of its own
    // (re-check H3).
    try {
      text = await request.text();
    } catch {
      throw new ApiHttpError(400, "Invalid JSON body");
    }
  } else if (request.body) {
    // A body that is not JSON is refused on its first non-empty chunk, and
    // the rest of the stream is never read (re-check H3).
    const reader = request.body.getReader();

    try {
      for (;;) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        if (value.byteLength > 0) {
          await reader.cancel().catch(() => undefined);
          throw new ApiHttpError(415, UNSUPPORTED_MUTATION_TYPE);
        }
      }
    } catch (error) {
      if (error instanceof ApiHttpError) {
        throw error;
      }

      throw new ApiHttpError(400, "Invalid JSON body");
    } finally {
      reader.releaseLock();
    }
  }

  try {
    // oxlint-disable-next-line typescript/no-unsafe-return -- Without a reviver JSON.parse can only return a JSON value or throw. Keep the original keys and numbers for the route schema. AL-2728
    return JSON.parse(text);
  } catch {
    throw new ApiHttpError(400, "Invalid JSON body");
  }
}

/**
 * The shared reader for a handler whose body is optional: an empty or
 * malformed body reads as `null`, as `request.json().catch(() => null)` did,
 * but a non-empty body that is not JSON is still refused with 415.
 */
export async function readJsonBodyOrNull(request: Request): Promise<Json> {
  try {
    return await ensureJsonBody(request);
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 415) {
      throw error;
    }

    return null;
  }
}

function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

function isHttpErrorStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 400 && status <= 599;
}

function hasDatabaseErrorFields(error: Error): boolean {
  if ("code" in error && isText(error.code) && error.code.length > 0) {
    return true;
  }

  if ("details" in error && error.details !== undefined) {
    return true;
  }

  if ("hint" in error && error.hint !== undefined) {
    return true;
  }

  return false;
}

function authRefusal(error: Error): ApiHttpError | null {
  if (hasDatabaseErrorFields(error)) {
    return null;
  }

  const msg = error.message;

  if (msg === "Unauthorized") {
    return new ApiHttpError(401, msg);
  }

  if (msg === "Forbidden" || msg.startsWith("Forbidden: ")) {
    return new ApiHttpError(403, msg);
  }

  return null;
}

function* errorCauses(cause: unknown) {
  let current = cause;

  for (let depth = 0; depth <= 5 && isObjectValue(current); depth += 1) {
    yield current;

    if (!("cause" in current) || current.cause === current) {
      return;
    }

    current = current.cause;
  }
}

function getDatabaseError(chain: Iterable<object>): DatabaseErrors[string] {
  for (const error of chain) {
    if ("code" in error && isText(error.code)) {
      const mapped = DATABASE_ERROR_BY_CODE[error.code];

      if (mapped) {
        return mapped;
      }
    }
  }

  return undefined;
}

function getRawErrorMessage(chain: Iterable<object>): string | null {
  for (const error of chain) {
    if (error instanceof Error && error.message.length > 0) {
      return error.message;
    }

    if (
      "message" in error &&
      isText(error.message) &&
      error.message.length > 0
    ) {
      return error.message;
    }
  }

  return null;
}

function safeFallbackMessage(
  status: number,
  fallbackMessage: string,
  rawMessage: string | null,
): string {
  if (status >= 500) {
    return "Internal error";
  }

  const trimmed = fallbackMessage.trim();
  const trimmedRaw = rawMessage?.trim() ?? null;

  const isExplicitSafeFallback =
    trimmed.length > 0 &&
    trimmed !== "Internal error" &&
    (!trimmedRaw || !trimmed.includes(trimmedRaw));

  if (isExplicitSafeFallback) {
    return trimmed;
  }

  return SAFE_MESSAGE_BY_STATUS[status] ?? "Request failed.";
}

function getStatus(chain: Iterable<object>): number | undefined {
  for (const error of chain) {
    if (
      "status" in error &&
      isNumber(error.status) &&
      isHttpErrorStatus(error.status)
    ) {
      return error.status;
    }

    if (
      "response" in error &&
      isObjectValue(error.response) &&
      "status" in error.response &&
      isNumber(error.response.status) &&
      isHttpErrorStatus(error.response.status)
    ) {
      return error.response.status;
    }

    if ("code" in error && isText(error.code)) {
      return DATABASE_ERROR_BY_CODE[error.code]?.status;
    }
  }

  return undefined;
}

function hasIssueMessage(issue: unknown): issue is { message: string } {
  return (
    typeof issue === "object" &&
    issue !== null &&
    "message" in issue &&
    typeof issue.message === "string"
  );
}

function getZodErrorMessage(error: ZodError): string {
  const firstIssue = error.issues[0];

  if (!firstIssue) {
    return "Invalid request";
  }

  if (firstIssue.code === "invalid_union" && "errors" in firstIssue) {
    const branchErrors = firstIssue.errors;

    if (Array.isArray(branchErrors)) {
      for (const branch of branchErrors) {
        if (!Array.isArray(branch)) {
          continue;
        }

        for (const nestedIssue of branch) {
          if (
            hasIssueMessage(nestedIssue) &&
            nestedIssue.message.length > 0 &&
            nestedIssue.message !== "Invalid input"
          ) {
            return nestedIssue.message;
          }
        }
      }
    }
  }

  return firstIssue.message;
}

function isSessionUnavailable(
  error: unknown,
): error is Error & { name: "SessionUnavailableError" } {
  return error instanceof Error && error.name === "SessionUnavailableError";
}

function workspaceRefusal(error: { hint: unknown }): ApiHttpError | null {
  if (error.hint === WORKER_RECORD_NOT_SET_UP_HINT) {
    return new ApiHttpError(
      409,
      WORKER_RECORD_NOT_SET_UP_MESSAGE,
      undefined,
      WORKER_RECORD_NOT_SET_UP,
    );
  }

  if (error.hint === WORKER_RECORD_CHANGED_HINT) {
    return new ApiHttpError(
      409,
      WORKER_RECORD_CHANGED_MESSAGE,
      undefined,
      WORKER_RECORD_CHANGED,
    );
  }

  return null;
}

export function toApiHttpError(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- The normalizer must handle arbitrary throws and nested database error codes before it can assign an HTTP status. AL-2728
  error: unknown,
  fallbackMessage = "Internal error",
): ApiHttpError {
  if (error instanceof ApiHttpError) {
    return error;
  }

  if (error instanceof ZodError) {
    return new ApiHttpError(400, getZodErrorMessage(error));
  }

  // The resolver refused the tenant or assignment the request proposed
  // (`ScopeRefusedError` from @asym/auth/context, known by name so this
  // module stays free of the auth runtime): the same 401 as before, marked so
  // the browser can tell it from any other (AL-2675, JB1).
  if (error instanceof Error && error.name === "ScopeRefusedError") {
    const reason = "reason" in error ? error.reason : undefined;

    return new ApiHttpError(401, error.message, {
      [SCOPE_REFUSED_HEADER]: isText(reason) ? reason : "refused",
    });
  }

  if (error instanceof Error && error.name === "SessionEndedError") {
    return new ApiHttpError(
      401,
      "Sign in again.",
      SESSION_CACHE_HEADERS,
      "SESSION_EXPIRED",
    );
  }

  if (isSessionUnavailable(error)) {
    return new ApiHttpError(
      503,
      SESSION_UNAVAILABLE_MESSAGE,
      SESSION_CACHE_HEADERS,
      SESSION_UNAVAILABLE,
    );
  }

  const workspace =
    isObjectValue(error) && "hint" in error ? workspaceRefusal(error) : null;

  if (workspace) {
    return workspace;
  }

  const refusal = error instanceof Error ? authRefusal(error) : null;

  if (refusal) {
    return refusal;
  }

  const databaseError = getDatabaseError(errorCauses(error));

  if (databaseError) {
    return new ApiHttpError(
      databaseError.status,
      databaseError.message,
      undefined,
      undefined,
      { cause: error },
    );
  }

  const status = getStatus(errorCauses(error)) ?? 500;

  const message = safeFallbackMessage(
    status,
    fallbackMessage,
    getRawErrorMessage(errorCauses(error)),
  );

  return new ApiHttpError(status, message, undefined, undefined, {
    cause: error,
  });
}

export function errorResponseHeaders(
  status: number,
  headers?: Headers | Readonly<Record<string, string>>,
) {
  if (status !== 401 && status !== 403) {
    return headers;
  }

  const result = new Headers(headers);

  for (const [name, value] of Object.entries(SESSION_CACHE_HEADERS)) {
    const supplied = result.get(name);

    if (
      supplied === null ||
      (name === "Cache-Control" &&
        !supplied
          .toLowerCase()
          .split(/\s*,\s*/)
          .includes("no-store"))
    ) {
      result.set(name, value);
    }
  }

  return result;
}

interface ErrorBody {
  error: string;
  requestId?: string;
  code?: string;
  nextStep?: string;
  present?: NonNullable<SafeOutcome["present"]>;
}

export function toErrorResponse(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- A handler can throw any value. Check the original error identity before exposing a message for a server failure. AL-2728
  error: unknown,
  fallbackMessage = "Internal error",
  requestId?: string,
) {
  const normalized = toApiHttpError(error, fallbackMessage);
  const sessionUnavailable = normalized.code === SESSION_UNAVAILABLE;
  const { safeOutcome } = normalized;

  const message =
    normalized.status >= 500 &&
    !sessionUnavailable &&
    !safeOutcome &&
    !(error instanceof ApiResponseContractError)
      ? "Internal error"
      : normalized.message;

  const body: ErrorBody = {
    error: message,
  };

  if (requestId) {
    body.requestId = requestId;
  }

  if (normalized.code && (normalized.status < 500 || sessionUnavailable)) {
    body.code = normalized.code;
  }

  if (safeOutcome) {
    body.code = safeOutcome.code;
    body.nextStep = safeOutcome.nextStep;

    if (safeOutcome.present) {
      body.present = safeOutcome.present;
    }
  }

  return NextResponse.json(body, {
    status: normalized.status,
    headers: errorResponseHeaders(normalized.status, normalized.headers),
  });
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Only a session outage becomes a response. Every other thrown value must propagate unchanged. AL-2728
export function respondToSessionOutage(error: unknown) {
  if (!isSessionUnavailable(error)) {
    throw error;
  }

  return toErrorResponse(error);
}

function safeErrorName(error: Error | null): string {
  return error && SAFE_ERROR_NAME_PATTERN.test(error.name)
    ? error.name
    : "Error";
}

function safeErrorCode(chain: Iterable<object>): string | null {
  for (const error of chain) {
    const rawCode = "code" in error ? error.code : null;

    if (isText(rawCode) && SAFE_ERROR_CODE_PATTERN.test(rawCode)) {
      return rawCode;
    }
  }

  return null;
}

const CALLER_REFUSAL_STATUSES = new Set([401, 403, 409]);

export function isCallerRefusal(error: ApiHttpError): boolean {
  return (
    CALLER_REFUSAL_STATUSES.has(error.status) ||
    /^PGRST30\d$/.test(safeErrorCode(errorCauses(error)) ?? "")
  );
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Extract only allowlisted names and codes even when a provider throws a primitive or a plain object. AL-2728
export function logApiError(operation: string, error: unknown): void {
  console.error(`[${operation}] Request failed`, {
    operation,
    name: safeErrorName(error instanceof Error ? error : null),
    code: safeErrorCode(errorCauses(error)),
  });
}

export async function reportOperationFailure(
  operation: string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Handler rejections can carry arbitrary values. Only sanitized frames and validated metadata reach the reporter. AL-2728
  error: unknown,
  requestId: string,
  status: number,
  capture?: typeof import("@asym/lib/monitoring/sentry").captureError,
) {
  const name = safeErrorName(error instanceof Error ? error : null);
  const code = safeErrorCode(errorCauses(error));
  const sanitized = new Error("Request failed");
  sanitized.name = name;

  // Node heads a stack with "Name: message", or "Name" alone when the message
  // is empty (fix check M1).
  const header =
    error instanceof Error
      ? `${error.message ? `${error.name}: ${error.message}` : error.name}\n`
      : null;

  if (header && error instanceof Error && error.stack?.startsWith(header)) {
    const frames = error.stack
      .slice(header.length)
      .split("\n")
      .filter((line) => /^\s+at /.test(line));

    sanitized.stack = [`${name}: Request failed`, ...frames].join("\n");
  }

  const diagnostic = { requestId, status, name, code, stack: sanitized.stack };
  console.error(`[${operation}] Request failed`, diagnostic);

  try {
    // The Sentry reporter alone, not the monitoring barrel, which also
    // re-exports a client module and the admin-client audit scanner.
    const captureError =
      capture ?? (await import("@asym/lib/monitoring/sentry")).captureError;

    captureError(sanitized, diagnostic, { request_id: requestId });
  } catch {
    console.error(`[${operation}] Error tracker unavailable`, { requestId });
  }
}
