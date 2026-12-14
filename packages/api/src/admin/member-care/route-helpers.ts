import type { JsonObject } from "@asym/database/types";
import { NextResponse } from "next/server";
import { ZodError, z } from "zod";
import type { ZodType } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";

type JsonResult<T> =
  | { ok: true; body: T }
  | { ok: false; response: NextResponse };

function isPgCodedError(value: unknown): value is { code: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string"
  );
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getPgErrorCode(cause: unknown): string | null {
  return isPgCodedError(cause) ? cause.code : null;
}

export async function readJsonBody<T>(
  request: Request,
  schema: ZodType<T>,
): Promise<JsonResult<T>>;
export async function readJsonBody(
  request: Request,
): Promise<JsonResult<JsonObject>>;
export async function readJsonBody<T>(
  request: Request,
  schema?: ZodType<T>,
): Promise<JsonResult<T | JsonObject>> {
  try {
    const body = await ensureJsonBody(request);

    if (!isJsonObject(body)) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "JSON body must be an object." },
          { status: 400 },
        ),
      };
    }

    if (schema) {
      const parsed = schema.safeParse(body);

      if (!parsed.success) {
        return {
          ok: false,
          response: NextResponse.json(
            {
              error: "Invalid request payload.",
              details: z.flattenError(parsed.error),
            },
            { status: 422 },
          ),
        };
      }

      return { ok: true, body: parsed.data };
    }

    return { ok: true, body };
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 415) {
      return {
        ok: false,
        response: NextResponse.json({ error: error.message }, { status: 415 }),
      };
    }

    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON body." },
        { status: 400 },
      ),
    };
  }
}

export function toApiErrorResponse(
  cause: unknown,
  fallbackMessage: string,
  status = 500,
): NextResponse {
  if (cause instanceof ZodError) {
    return NextResponse.json(
      {
        error: "Invalid request payload.",
        details: z.flattenError(cause),
      },
      { status: 422 },
    );
  }

  if (getPgErrorCode(cause) === "42501") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (getPgErrorCode(cause) === "P0002") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ error: fallbackMessage }, { status });
}

export function toMutationErrorResponse(
  cause: unknown,
  fallbackMessage: string,
): NextResponse {
  if (getPgErrorCode(cause) === "22023") {
    return NextResponse.json(
      { error: "Invalid request payload." },
      { status: 422 },
    );
  }

  return toApiErrorResponse(cause, fallbackMessage, 500);
}
