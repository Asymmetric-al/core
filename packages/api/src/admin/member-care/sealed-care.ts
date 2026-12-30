import { SEALED_CARE_REVIEW_FIRST } from "@asym/database/sealed-care";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { ZodType } from "zod";

import { readJsonBody } from "./route-helpers";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import { logApiError } from "../../shared/http-errors";

type DatabaseRefusal = { code?: string; hint?: string | null };

type DatabaseAnswer = { data: unknown; error: DatabaseRefusal | null };

type Refusal = { status: number; error: string };

const REFUSALS = new Map<string, Refusal>([
  [
    "SEALED_CARE_OWN_RECORD",
    {
      status: 403,
      error:
        "This is your own record, so you can’t open or start a sealed case about it. Ask another Member Care colleague.",
    },
  ],
  [
    "SEALED_CARE_LEAD_ONLY",
    { status: 403, error: "Only a lead of this case can do this." },
  ],
  [
    "SEALED_CARE_READ_ONLY",
    {
      status: 403,
      error: "Emergency access lets you read this case, not write in it.",
    },
  ],
  [
    "SEALED_CARE_CLOSED",
    {
      status: 409,
      error: "This case is closed. A lead can reopen it to add to it.",
    },
  ],
  [
    "SEALED_CARE_PERSON",
    {
      status: 409,
      error:
        "This person can’t be on the case. Only somebody else with Member Care access can.",
    },
  ],
  [
    "SEALED_CARE_LAST_LEAD",
    {
      status: 409,
      error:
        "This case needs a lead. Make somebody else a lead first, then try again.",
    },
  ],
  [
    "SEALED_CARE_HAS_LEAD",
    {
      status: 409,
      error:
        "This case has a lead with Member Care access. Ask them to add you.",
    },
  ],
  [
    "SEALED_CARE_USE_REVIEWED",
    {
      status: 409,
      error:
        "Your emergency access was already reviewed, so start emergency access again to take over this case.",
    },
  ],
  [
    "SEALED_CARE_REVIEW_CHANGED",
    { status: 409, error: "This changed. Read it again." },
  ],
  [
    "SEALED_CARE_REVIEW_FIRST",
    { status: 409, error: SEALED_CARE_REVIEW_FIRST },
  ],
  [
    "SEALED_CARE_RECEIVER",
    {
      status: 409,
      error:
        "This person can’t receive conversations. Only somebody with Member Care access can.",
    },
  ],
  [
    "SEALED_CARE_INTAKE_LINKED",
    {
      status: 409,
      error:
        "This conversation already belongs to a sealed case. Only the people on that case can open it.",
    },
  ],
  [
    "SEALED_CARE_INTAKE_NEW_REPLY",
    {
      status: 409,
      error: "A new reply came. Read it before you close the conversation.",
    },
  ],
  [
    "SEALED_CARE_REQUEST_REUSED",
    {
      status: 409,
      error:
        "This was already sent with something else in it. Reload the page and check what is saved before you try again.",
    },
  ],
]);

const guid = z.guid();

function refuse(status: number, error: string, code?: string) {
  return NextResponse.json(code === undefined ? { error } : { error, code }, {
    status,
    headers: SESSION_CACHE_HEADERS,
  });
}

export function sealedCareNotFound() {
  return refuse(404, "Not found");
}

export function sealedCareId(value: string | undefined): string | null {
  const id = guid.safeParse(value);

  return id.success ? id.data : null;
}

export async function sealedCareBody<T>(request: Request, schema: ZodType<T>) {
  const read = await readJsonBody(request);

  if (!read.ok) {
    return read;
  }

  const parsed = schema.safeParse(read.body);

  return parsed.success
    ? { ok: true as const, body: parsed.data }
    : {
        ok: false as const,
        response: refuse(
          422,
          parsed.error.issues[0]?.message ?? "Invalid request payload.",
        ),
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
    return sealedCareNotFound();
  }

  if (error.code === "42501" || error.code === "22004") {
    return refuse(403, "Forbidden");
  }

  return error.code === "22023"
    ? refuse(422, "Invalid request payload.")
    : null;
}

export async function sealedCareAnswer<T>(
  operation: string,
  asked: PromiseLike<DatabaseAnswer>,
  schema: ZodType<T>,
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
      `admin.member-care.${operation}`,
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
