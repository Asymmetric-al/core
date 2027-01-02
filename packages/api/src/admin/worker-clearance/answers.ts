import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
} from "../../shared/http-errors";

type DatabaseRefusal = {
  code?: string;
  hint?: string | null;
  message?: string;
};

type DatabaseAnswer = { data: unknown; error: DatabaseRefusal | null };

const REFUSALS = new Map([
  [
    "SECURITY_CLEARANCE_REQUIRED",
    { status: 403, error: "This needs Security Clearance." },
  ],
  [
    "IDENTITY_ACCESS_OWN",
    {
      status: 403,
      error:
        "This is your own access, so somebody else with Security Clearance decides about it.",
    },
  ],
  [
    "IDENTITY_ACCESS_REQUEST_REUSED",
    {
      status: 409,
      error:
        "This was already sent with something else in it. Reload the page before you try again.",
    },
  ],
  [
    "IDENTITY_ACCESS_ALREADY_HELD",
    { status: 409, error: "You can already open this worker’s legal name." },
  ],
  [
    "IDENTITY_ACCESS_ALREADY_ASKED",
    { status: 409, error: "You already asked about this worker." },
  ],
  [
    "IDENTITY_ACCESS_NOT_OPEN",
    {
      status: 409,
      error: "Somebody already dealt with this. Reload the page.",
    },
  ],
  [
    "IDENTITY_ACCESS_STILL_LIVE",
    {
      status: 409,
      error: "This emergency access is still in use. End it, then review it.",
    },
  ],
]);

const BUSY = new Set(["55P03", "40001", "40P01"]);

const guid = z.guid();

function refuse(status: number, error: string, code?: string) {
  return NextResponse.json(code === undefined ? { error } : { error, code }, {
    status,
    headers: SESSION_CACHE_HEADERS,
  });
}

export const notFound = () => refuse(404, "Not found");

export const invalid = (error = "Check the form and try again.") =>
  refuse(422, error);

export function pathId(value: string | undefined): string | null {
  const id = guid.safeParse(value);

  return id.success ? id.data : null;
}

export async function bodyOf<T>(request: Request, schema: z.ZodType<T>) {
  let raw: unknown;

  try {
    raw = await ensureJsonBody(request);
  } catch (error) {
    return {
      ok: false as const,
      response: refuse(
        error instanceof ApiHttpError ? error.status : 400,
        "Check the form and try again.",
      ),
    };
  }

  const parsed = schema.safeParse(raw);

  return parsed.success
    ? { ok: true as const, body: parsed.data }
    : {
        ok: false as const,
        response: invalid(parsed.error.issues[0]?.message),
      };
}

function databaseRefusal(error: DatabaseRefusal): NextResponse | null {
  const staffRefusal = databaseStaffRefusal(error);

  if (staffRefusal) {
    return staffRefusal;
  }

  const known = REFUSALS.get(error.hint ?? "");

  if (known) {
    return refuse(known.status, known.error, error.hint ?? undefined);
  }

  if (error.code === "P0002") {
    return error.message === "No private identity for that worker"
      ? refuse(404, "No legal name is recorded for this worker.", "NO_IDENTITY")
      : notFound();
  }

  if (error.code === "42501" || error.code === "22004") {
    return refuse(403, "Forbidden");
  }

  if (error.code === "22023") {
    return invalid();
  }

  return BUSY.has(error.code ?? "")
    ? refuse(503, "Mission Control is busy. Try again.")
    : null;
}

export async function answerWith<T>(
  operation: string,
  asked: PromiseLike<DatabaseAnswer>,
  schema: z.ZodType<T>,
  options: { failure: string; status?: number; onAnswer?: () => void },
): Promise<NextResponse> {
  const { data, error } = await asked;
  const refusal = error ? databaseRefusal(error) : null;

  if (refusal) {
    return refusal;
  }

  const answer = schema.safeParse(data);

  if (error || !answer.success) {
    logApiError(
      `admin.worker-clearance.${operation}`,
      error ?? new Error("The database gave an unexpected answer."),
    );

    return refuse(500, options.failure);
  }

  options.onAnswer?.();

  return NextResponse.json(answer.data, {
    status: options.status ?? 200,
    headers: SESSION_CACHE_HEADERS,
  });
}
