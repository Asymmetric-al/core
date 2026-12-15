/**
 * Shared throwing JSON reader for database portal hooks.
 * Checks `response.ok` before consuming the body so error payloads still
 * surface while React Doctor's status-before-body rule stays honest.
 *
 * Error grammar matches `readErrorMessage` in `@asym/lib` (string `error`,
 * then string `message`, else status). This file cannot import that helper:
 * `@asym/lib` already depends on `@asym/database`.
 */

import { z } from "zod";

import { answeredCode } from "../worker-record-state";

const portalErrorBodySchema = z.object({
  error: z.string().optional().catch(undefined),
  message: z.string().optional().catch(undefined),
});

type PortalErrorBody = z.output<typeof portalErrorBodySchema>;

function readPortalErrorMessage(body: PortalErrorBody): string | null {
  if (body.error !== undefined && body.error.trim().length > 0) {
    return body.error;
  }

  if (body.message !== undefined && body.message.trim().length > 0) {
    return body.message;
  }

  return null;
}

export async function readErrorBody(
  response: Response,
): Promise<PortalErrorBody> {
  const parsed = portalErrorBodySchema.safeParse(
    await response.json().catch(() => null),
  );

  return parsed.success ? parsed.data : {};
}

export async function readErrorText(
  response: Response,
  fallback: string,
): Promise<string> {
  const { error } = await readErrorBody(response);

  return error ?? fallback;
}

export async function parseJsonResponse<T>(
  response: Response,
  schema?: z.ZodType<T>,
): Promise<T> {
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const errorBody = portalErrorBodySchema.safeParse(payload);

    throw Object.assign(
      new Error(
        (errorBody.success ? readPortalErrorMessage(errorBody.data) : null) ??
          `Request failed with status ${response.status}`,
      ),
      { status: response.status, code: answeredCode(payload) },
    );
  }

  const payload: unknown = await response.json().catch(() => null);

  if (
    payload === null ||
    payload === false ||
    payload === 0 ||
    payload === ""
  ) {
    throw new Error("Request returned an empty response.");
  }

  if (schema === undefined) {
    return payload as T;
  }

  const parsed = schema.safeParse(payload);

  if (!parsed.success) {
    throw new Error("Request returned an unexpected response.", {
      cause: parsed.error,
    });
  }

  return parsed.data;
}
