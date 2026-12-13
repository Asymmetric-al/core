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

const STATUS_BY_ERROR_CODE: Record<string, number> = {
  "23503": 409, // foreign_key_violation
  "23505": 409, // unique_violation
  "42501": 403, // insufficient_privilege
  PGRST116: 404,
};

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

        if (done) break;

        if (value.byteLength > 0) {
          await reader.cancel().catch(() => undefined);
          throw new ApiHttpError(415, UNSUPPORTED_MUTATION_TYPE);
        }
      }
    } catch (error) {
      if (error instanceof ApiHttpError) throw error;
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
    if (error instanceof ApiHttpError && error.status === 415) throw error;

    return null;
  }
}

function isHttpErrorStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 400 && status <= 599;
}

function getStatusFromUnknown(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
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
    return STATUS_BY_ERROR_CODE[error.code];
  }

  if ("cause" in error && error.cause !== error) {
    const causeStatus = getStatusFromUnknown(error.cause);

    if (causeStatus !== undefined) return causeStatus;
  }

  if (error instanceof Error && error.message) {
    const msg = error.message;

    if (msg.includes("Unauthorized")) return 401;

    if (msg.includes("Forbidden")) return 403;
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
        if (!Array.isArray(branch)) continue;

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

  if (workspace) return workspace;

  const message = error instanceof Error ? error.message : fallbackMessage;
  const status = getStatusFromUnknown(error) ?? 500;

  return new ApiHttpError(status, message);
}

function workspaceRefusal(error: unknown): ApiHttpError | null {
  if (typeof error !== "object" || error === null || !("hint" in error))
    return null;

  if (error.hint === WORKER_RECORD_NOT_SET_UP_HINT)
    return new ApiHttpError(
      409,
      WORKER_RECORD_NOT_SET_UP_MESSAGE,
      undefined,
      WORKER_RECORD_NOT_SET_UP,
    );

  if (error.hint === WORKER_RECORD_CHANGED_HINT)
    return new ApiHttpError(
      409,
      WORKER_RECORD_CHANGED_MESSAGE,
      undefined,
      WORKER_RECORD_CHANGED,
    );

  return null;
}

export function errorResponseHeaders(
  status: number,
  headers?: Headers | Readonly<Record<string, string>>,
) {
  if (status !== 401 && status !== 403) return headers;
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
  if (!isSessionUnavailable(error)) throw error;

  return toErrorResponse(error);
}

export async function reportOperationFailure(
  operation: string,
  error: unknown,
  requestId: string,
  status: number,
) {
  const name =
    error instanceof Error &&
    /^(?:Type|Range|Reference|Syntax|Aggregate|ApiHttp)?Error$/.test(error.name)
      ? error.name
      : "Error";

  const rawCode =
    error && typeof error === "object" && "code" in error ? error.code : null;

  const code =
    typeof rawCode === "string" &&
    /^(?:[0-9A-Z]{5}|PGRST\d{3}|E(?:CONNRESET|CONNREFUSED|TIMEDOUT))$/.test(
      rawCode,
    )
      ? rawCode
      : null;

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
