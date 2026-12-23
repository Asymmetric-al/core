import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../../identity/staff-refusal";
import { logApiError } from "../../shared/http-errors";

import type { AccountingBlock, PolicyBlock } from "./answer";
import type { ChangeResult } from "./service";

export const NO_STORE = { "Cache-Control": "private, no-store" };

const databaseError = z.object({
  code: z.string().optional(),
  hint: z.string().nullish(),
});

export const BLOCKED: Record<AccountingBlock, string> = {
  legal_entity_missing:
    "Your organization has no legal entity yet, so accounting can’t start.",
  multi_entity_not_ready:
    "Accounting works with one legal entity for now. Setup for more than one isn’t available yet.",
};

export const refuse = (
  status: number,
  code: string,
  error: string,
  extra: { currentRevision?: number; currentVersion?: number } = {},
) =>
  NextResponse.json({ code, error, ...extra }, { status, headers: NO_STORE });

export const notFound = () =>
  refuse(404, "not_permitted_or_not_found", "Accounting wasn’t found.");

export function failed(operation: string, cause: unknown, message: string) {
  const error = databaseError.safeParse(cause);
  const refusal = error.success ? databaseStaffRefusal(error.data) : null;

  if (refusal) {
    return refusal;
  }

  logApiError(operation, cause);

  return refuse(503, "unavailable", message);
}

export function scopeOf(search: URLSearchParams) {
  const names = [...search.keys()];

  return new Set(names).size === names.length
    ? Object.fromEntries(search)
    : null;
}

export function answerChange<Refusal extends string>(
  operation: string,
  result: ChangeResult<
    { readonly outcome: "applied" | "exact_replay" },
    Refusal
  >,
  words: {
    refused: Record<Refusal, string>;
    stale: string;
    blocked: Record<PolicyBlock, string>;
  },
) {
  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "invalid": {
      return result.reason
        ? refuse(422, result.reason, words.refused[result.reason])
        : refuse(400, "invalid", "Check the request and try again.");
    }

    case "stale": {
      return refuse(409, "stale", words.stale);
    }

    case "semantic_conflict": {
      return refuse(
        409,
        "semantic_conflict",
        "This request was already used for something else. Reload the page and try again.",
      );
    }

    case "blocked": {
      return refuse(409, result.reason, words.blocked[result.reason]);
    }

    case "unavailable":
    case "unconfirmed": {
      return failed(
        operation,
        result.cause,
        "We couldn’t tell whether this was saved. Check the page before you try again.",
      );
    }

    case "applied":
    case "exact_replay": {
      return NextResponse.json(result, { headers: NO_STORE });
    }

    default: {
      return result satisfies never;
    }
  }
}
