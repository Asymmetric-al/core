import { ownApiFetch } from "@asym/database/own-api";

/**
 * Wrappers for calls to the app's own API that never throw. Each call goes
 * through `ownApiFetch`, so it carries the document's tenant and assignment
 * (plan 5.2; WP2b, AL-2675), and an address that is not an own-API path is
 * a failure, never a request.
 *
 * `fetch()` resolves on HTTP 4xx/5xx, so callers that read the body first
 * silently treat an error payload as data. These helpers check
 * `response.ok` before touching the body and fold every failure mode
 * (network rejection, HTTP error, unparseable body) into a discriminated
 * result, which also keeps React hooks free of `try`/`finally` and
 * `throw`-inside-`try` shapes the React Compiler cannot lower yet.
 */

export type FetchJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly FetchJsonValue[]
  | { readonly [key: string]: FetchJsonValue };

export type FetchFailure =
  | {
      kind: "http";
      status: number;
      /** Parsed JSON error body, or `null` when the body was not JSON. */
      payload: FetchJsonValue;
      message: string;
    }
  | { kind: "network"; cause: unknown; message: string }
  | { kind: "parse"; status: number; cause: unknown; message: string };

export type FetchResult =
  | { ok: true; response: Response }
  | { ok: false; error: FetchFailure };

export type FetchJsonResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; error: FetchFailure };

function isFetchJsonValue(value: unknown): value is FetchJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isFetchJsonValue);
  }

  if (typeof value === "object") {
    return Object.values(value).every(isFetchJsonValue);
  }

  return false;
}

function isErrorPayloadObject(value: FetchJsonValue): value is {
  readonly error?: FetchJsonValue;
  readonly message?: FetchJsonValue;
} {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringValue(value: FetchJsonValue | undefined): value is string {
  return typeof value === "string";
}

/** Pull a human-readable message out of the API error conventions used here. */
export function readErrorMessage(payload: FetchJsonValue): string | null {
  if (!isErrorPayloadObject(payload)) {
    return null;
  }

  const { error, message } = payload;

  if (isStringValue(error) && error.trim().length > 0) {
    return error;
  }

  if (isStringValue(message) && message.trim().length > 0) {
    return message;
  }

  return null;
}

function describeInput(input: string): string {
  return input;
}

export type JsonBody<T> = {
  ok: boolean;
  status: number;
  /** Parsed JSON body, or `null` when the body was empty or not JSON. */
  body: T | null;
};

/**
 * Read a JSON body regardless of status while still checking `response.ok`
 * first. Many API routes here return `{ error }` payloads on 4xx/5xx that the
 * caller wants to surface, so the body is needed on both branches; doing the
 * status check before consuming the stream keeps that explicit and audited in
 * one place.
 */
export async function readJsonBody(
  response: Response,
): Promise<JsonBody<unknown>> {
  const ok = response.ok;
  const body: unknown = await response.json().catch(() => null);

  return { ok, status: response.status, body };
}

/** An own-API call that resolves to a result; the body is untouched on success. */
export async function fetchResult(
  input: string,
  init?: RequestInit,
  transport = ownApiFetch,
): Promise<FetchResult> {
  let response: Response;

  try {
    response = await transport(input, init);
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: "network",
        cause: error,
        message:
          error instanceof Error && error.message
            ? error.message
            : `Request to ${describeInput(input)} failed`,
      },
    };
  }

  if (!response.ok) {
    const rawPayload: unknown = await response.json().catch(() => null);

    const payload: FetchJsonValue = isFetchJsonValue(rawPayload)
      ? rawPayload
      : null;

    return {
      ok: false,
      error: {
        kind: "http",
        status: response.status,
        payload,
        message:
          readErrorMessage(payload) ??
          `Request failed with status ${response.status}`,
      },
    };
  }

  return { ok: true, response };
}

export type FetchJsonObject = { readonly [key: string]: FetchJsonValue };

export function isJsonObject(
  value: FetchJsonValue | undefined,
): value is FetchJsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `fetchResult` plus a JSON body parse on success. */
export async function fetchDecodedJsonResult<T>(
  input: string,
  decode: (body: FetchJsonValue) => T,
  init?: RequestInit,
  transport = ownApiFetch,
): Promise<FetchJsonResult<T>> {
  const result = await fetchResult(input, init, transport);

  if (!result.ok) {
    return result;
  }

  let body: unknown;

  try {
    body = await result.response.json();
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: "parse",
        status: result.response.status,
        cause: error,
        message: `Response from ${describeInput(input)} was not valid JSON`,
      },
    };
  }

  try {
    if (!isFetchJsonValue(body)) {
      throw new TypeError("Expected a JSON value");
    }

    const data = decode(body);

    return { ok: true, status: result.response.status, data };
  } catch (error) {
    return {
      ok: false,
      error: {
        kind: "parse",
        status: result.response.status,
        cause: error,
        message: `Response from ${describeInput(input)} had an unexpected format`,
      },
    };
  }
}

export function fetchJsonResult(
  input: string,
  init?: RequestInit,
  transport = ownApiFetch,
): Promise<FetchJsonResult<FetchJsonValue>> {
  return fetchDecodedJsonResult(input, (value) => value, init, transport);
}
