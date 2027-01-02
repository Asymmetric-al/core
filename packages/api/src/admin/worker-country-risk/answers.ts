import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";

import { databaseStaffRefusal } from "../../identity/staff-refusal";
import { logApiError } from "../../shared/http-errors";
import { invalid, notFound } from "../worker-clearance/answers";

import type { z } from "zod";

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
    "COUNTRY_RISK_CHANGED",
    {
      status: 409,
      error: "Somebody changed the policy. Reload the page and check it again.",
    },
  ],
  [
    "COUNTRY_RISK_REQUEST_REUSED",
    {
      status: 409,
      error:
        "This was already sent with something else in it. Reload the page before you try again.",
    },
  ],
  [
    "COUNTRY_RISK_REVIEW_CLOSED",
    {
      status: 409,
      error: "Somebody already dealt with this. Reload the page.",
    },
  ],
  [
    "COUNTRY_RISK_ALIAS_REQUIRED",
    {
      status: 409,
      error: "This worker needs a public alias before this can be closed.",
    },
  ],
  [
    "WORKER_LEVEL_CHANGED",
    {
      status: 409,
      error:
        "Somebody changed this worker’s level. Reload the page and check it again.",
    },
  ],
  [
    "WORKER_CONSENT_REQUIRED",
    {
      status: 409,
      error: "Record the worker’s agreement before you lower their protection.",
    },
  ],
]);

const ALIAS_HINTS = new Map([
  [
    "alias_repeats_known_name",
    {
      status: 400,
      code: "ALIAS_ALREADY_KNOWN",
      error:
        "Core already uses this name for the worker, so people may know it. Choose a different alias, or confirm below.",
    },
  ],
  [
    "alias_confirmation_refused",
    {
      status: 400,
      code: "PSEUDONYM_NOT_CONFIRMABLE",
      error:
        "This name can’t be confirmed as a pseudonym. Choose a different alias.",
    },
  ],
]);

const BUSY = new Set(["55P03", "40001", "40P01"]);

function refuse(status: number, error: string, code?: string) {
  return NextResponse.json(code === undefined ? { error } : { error, code }, {
    status,
    headers: SESSION_CACHE_HEADERS,
  });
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
    return notFound();
  }

  if (error.code === "42501" || error.code === "22004") {
    return refuse(403, "Forbidden");
  }

  if (error.code === "22023") {
    return invalid();
  }

  if (error.code === "23514") {
    const aliasHint = ALIAS_HINTS.get(error.hint ?? "");

    if (aliasHint) {
      return refuse(aliasHint.status, aliasHint.error, aliasHint.code);
    }

    if (error.message?.endsWith("must differ from the legal name")) {
      return refuse(
        400,
        "The public alias must differ from the worker’s legal name.",
        "ALIAS_IS_LEGAL_NAME",
      );
    }

    if (error.message?.includes("alias")) {
      return refuse(
        422,
        "Give this worker a public alias that differs from their legal name.",
        "ALIAS_REQUIRED",
      );
    }
  }

  return BUSY.has(error.code ?? "")
    ? refuse(503, "Mission Control is busy. Try again.")
    : null;
}

export async function answerWith<T extends object>(
  operation: string,
  asked: PromiseLike<DatabaseAnswer>,
  schema: z.ZodType<T>,
  options: {
    failure: string;
    status?: number;
    notice?: (answer: T) => string | null;
  },
): Promise<NextResponse> {
  const { data, error } = await asked;
  const refusal = error ? databaseRefusal(error) : null;

  if (refusal) {
    return refusal;
  }

  const answer = schema.safeParse(data);

  if (error || !answer.success) {
    logApiError(
      `admin.worker-country-risk.${operation}`,
      error ?? new Error("The database gave an unexpected answer."),
    );

    return refuse(500, options.failure);
  }

  return NextResponse.json(
    options.notice
      ? { ...answer.data, notice: options.notice(answer.data) }
      : answer.data,
    { status: options.status ?? 200, headers: SESSION_CACHE_HEADERS },
  );
}
