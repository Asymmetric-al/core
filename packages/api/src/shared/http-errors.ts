import {
  mutationMediaType,
  UNSUPPORTED_MUTATION_TYPE,
} from "@asym/auth/request-headers";
import { SCOPE_REFUSED_HEADER } from "@asym/database/request-scope-headers";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import {
  WORKER_RECORD_CHANGED,
  WORKER_RECORD_CHANGED_MESSAGE,
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "@asym/database/worker-record-state";
import { NextResponse } from "next/server";
import { ZodError } from "zod";

import {
  ApiHttpError,
  ApiOperatorRefusal,
  ApiResponseContractError,
} from "./api-http-error";

export const WORKER_RECORD_NOT_SET_UP_HINT = "worker_record_not_set_up";
const SESSION_UNAVAILABLE = "SESSION_UNAVAILABLE";
const SESSION_UNAVAILABLE_MESSAGE = "Session verification is unavailable.";
export const WORKER_RECORD_CHANGED_HINT = "worker_record_changed";

// Browser-safe modules import the class from "./api-http-error" directly;
// this re-export keeps the server-side import surface unchanged.
export {
  ApiHttpError,
  ApiOperatorRefusal,
  ApiResponseContractError,
} from "./api-http-error";

const DATABASE_ERROR_BY_CODE: Readonly<
  Record<string, { status: number; message: string }>
> = {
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

const SAFE_MESSAGE_BY_STATUS: Readonly<Record<number, string>> = {
  400: "Invalid request.",
  401: "Unauthorized",
  403: "You do not have permission to perform this action.",
  404: "Record not found.",
  409: "Conflict with an existing record.",
  422: "Invalid request.",
  429: "Too many requests.",
};

const SAFE_ERROR_NAME_PATTERN =
  /^(?:Type|Range|Reference|Syntax|Aggregate|ApiHttp)?Error$/;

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
export async function ensureJsonBody(request: Request): Promise<unknown> {
  let text = "";

  if (mutationMediaType(request) === "application/json") {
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
export async function readJsonBodyOrNull(request: Request): Promise<unknown> {
  try {
    return await ensureJsonBody(request);
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 415) {
      throw error;
    }

    return null;
  }
}

function isHttpErrorStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 400 && status <= 599;
}

function hasDatabaseErrorFields(error: object): boolean {
  if (
    "code" in error &&
    typeof error.code === "string" &&
    error.code.length > 0
  ) {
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

function authRefusal(error: unknown): ApiHttpError | null {
  if (!(error instanceof Error) || hasDatabaseErrorFields(error)) {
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

function getDatabaseErrorFromUnknown(
  error: unknown,
  depth = 0,
): { status: number; message: string } | undefined {
  if (depth > 5 || typeof error !== "object" || error === null) {
    return undefined;
  }

  if ("code" in error && typeof error.code === "string") {
    const mapped = DATABASE_ERROR_BY_CODE[error.code];

    if (mapped) {
      return mapped;
    }
  }

  if ("cause" in error && error.cause !== error) {
    return getDatabaseErrorFromUnknown(error.cause, depth + 1);
  }

  return undefined;
}

function getRawErrorMessage(error: unknown, depth = 0): string | null {
  if (depth > 5 || typeof error !== "object" || error === null) {
    return null;
  }

  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }

  if (
    "message" in error &&
    typeof error.message === "string" &&
    error.message.length > 0
  ) {
    return error.message;
  }

  if ("cause" in error && error.cause !== error) {
    return getRawErrorMessage(error.cause, depth + 1);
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

function getStatusFromUnknown(error: unknown, depth = 0): number | undefined {
  if (depth > 5 || typeof error !== "object" || error === null) {
    return undefined;
  }

  if (
    "status" in error &&
    typeof error.status === "number" &&
    isHttpErrorStatus(error.status)
  ) {
    return error.status;
  }

  if (
    "response" in error &&
    typeof error.response === "object" &&
    error.response !== null &&
    "status" in error.response &&
    typeof error.response.status === "number" &&
    isHttpErrorStatus(error.response.status)
  ) {
    return error.response.status;
  }

  if ("code" in error && typeof error.code === "string") {
    return DATABASE_ERROR_BY_CODE[error.code]?.status;
  }

  if ("cause" in error && error.cause !== error) {
    const causeStatus = getStatusFromUnknown(error.cause, depth + 1);

    if (causeStatus !== undefined) {
      return causeStatus;
    }
  }

  return undefined;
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
            typeof nestedIssue === "object" &&
            nestedIssue !== null &&
            "message" in nestedIssue &&
            typeof nestedIssue.message === "string" &&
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

function isSessionUnavailable(error: unknown) {
  return error instanceof Error && error.name === "SessionUnavailableError";
}

export function toApiHttpError(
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
    const reason = (error as Error & { reason?: unknown }).reason;

    return new ApiHttpError(401, error.message, {
      [SCOPE_REFUSED_HEADER]: typeof reason === "string" ? reason : "refused",
    });
  }

  if (isSessionUnavailable(error)) {
    return new ApiHttpError(
      503,
      SESSION_UNAVAILABLE_MESSAGE,
      SESSION_CACHE_HEADERS,
      SESSION_UNAVAILABLE,
    );
  }

  const workspace = workspaceRefusal(error);

  if (workspace) {
    return workspace;
  }

  const refusal = authRefusal(error);

  if (refusal) {
    return refusal;
  }

  const databaseError = getDatabaseErrorFromUnknown(error);

  if (databaseError) {
    return new ApiHttpError(
      databaseError.status,
      databaseError.message,
      undefined,
      undefined,
      { cause: error },
    );
  }

  const status = getStatusFromUnknown(error) ?? 500;

  const message = safeFallbackMessage(
    status,
    fallbackMessage,
    getRawErrorMessage(error),
  );

  return new ApiHttpError(status, message, undefined, undefined, {
    cause: error,
  });
}

function workspaceRefusal(error: unknown): ApiHttpError | null {
  if (typeof error !== "object" || error === null || !("hint" in error)) {
    return null;
  }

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

export function toErrorResponse(
  error: unknown,
  fallbackMessage = "Internal error",
  requestId?: string,
) {
  const normalized = toApiHttpError(error, fallbackMessage);
  const sessionUnavailable = normalized.code === SESSION_UNAVAILABLE;

  const message =
    normalized.status >= 500 &&
    !sessionUnavailable &&
    !(error instanceof ApiResponseContractError) &&
    !(error instanceof ApiOperatorRefusal)
      ? "Internal error"
      : normalized.message;

  return NextResponse.json(
    {
      error: message,
      ...(requestId ? { requestId } : {}),
      ...(normalized.code && (normalized.status < 500 || sessionUnavailable)
        ? { code: normalized.code }
        : {}),
    },
    {
      status: normalized.status,
      headers: errorResponseHeaders(normalized.status, normalized.headers),
    },
  );
}

export function respondToSessionOutage(error: unknown) {
  if (!isSessionUnavailable(error)) {
    throw error;
  }

  return toErrorResponse(error);
}

function safeErrorName(error: unknown): string {
  return error instanceof Error && SAFE_ERROR_NAME_PATTERN.test(error.name)
    ? error.name
    : "Error";
}

function safeErrorCode(error: unknown, depth = 0): string | null {
  if (depth > 5 || !error || typeof error !== "object") {
    return null;
  }

  const rawCode = "code" in error ? error.code : null;

  if (typeof rawCode === "string" && SAFE_ERROR_CODE_PATTERN.test(rawCode)) {
    return rawCode;
  }

  if ("cause" in error && error.cause !== error) {
    return safeErrorCode(error.cause, depth + 1);
  }

  return null;
}

export function logApiError(operation: string, error: unknown): void {
  console.error(`[${operation}] Request failed`, {
    operation,
    name: safeErrorName(error),
    code: safeErrorCode(error),
  });
}

export async function reportOperationFailure(
  operation: string,
  error: unknown,
  requestId: string,
  status: number,
) {
  const name = safeErrorName(error);
  const code = safeErrorCode(error);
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
    const { captureError } = await import("@asym/lib/monitoring/sentry");
    captureError(sanitized, diagnostic, { request_id: requestId });
  } catch {
    console.error(`[${operation}] Error tracker unavailable`, { requestId });
  }
}
