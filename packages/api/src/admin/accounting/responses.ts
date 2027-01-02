import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../../identity/staff-refusal";
import { logApiError } from "../../shared/http-errors";

import { BALANCE_IS_RECONCILED, reconciledWords } from "./reconciled-balance";

import type { PolicyBlock } from "./answer";
import type { StepFailed } from "./service";
import type { ChangeResult, NotFound, Unavailable } from "./service-answers";

export const NO_STORE = { "Cache-Control": "private, no-store" };

const databaseError = z.object({
  code: z.string().optional(),
  hint: z.string().nullish(),
});

export const refuse = (
  status: number,
  code: string,
  error: string,
  extra: { currentRevision?: number; currentVersion?: number } = {},
) =>
  NextResponse.json({ code, error, ...extra }, { status, headers: NO_STORE });

export const notFound = () =>
  refuse(404, "not_permitted_or_not_found", "Accounting wasn’t found.");

function loggedFailure(
  operation: string,
  cause: unknown,
  ...said: Parameters<typeof refuse>
) {
  const error = databaseError.safeParse(cause);
  const refusal = error.success ? databaseStaffRefusal(error.data) : null;

  if (refusal) {
    return refusal;
  }

  logApiError(operation, cause);

  return refuse(...said);
}

export const failed = (operation: string, cause: unknown, message: string) =>
  loggedFailure(operation, cause, 503, "unavailable", message);

export function notSaved(operation: string, cause: unknown) {
  const reconciled = reconciledWords(cause);

  return reconciled === null
    ? loggedFailure(
        operation,
        cause,
        409,
        "not_saved",
        "This try couldn’t be finished and saved nothing. Check the page, then try again.",
      )
    : refuse(422, BALANCE_IS_RECONCILED, reconciled);
}

export function scopeOf(search: URLSearchParams) {
  const names = [...search.keys()];

  return new Set(names).size === names.length
    ? Object.fromEntries(search)
    : null;
}

export function answerFailure<Block extends string = PolicyBlock>(
  operation: string,
  result: StepFailed<Block>,
  blocked: Record<Block, string>,
) {
  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "invalid": {
      return refuse(400, "invalid", "Check the request and try again.");
    }

    case "semantic_conflict": {
      return refuse(
        409,
        "semantic_conflict",
        "This request was already used for something else. Reload the page and try again.",
      );
    }

    case "blocked": {
      return refuse(409, result.reason, blocked[result.reason]);
    }

    case "unavailable": {
      return notSaved(operation, result.cause);
    }

    case "unconfirmed": {
      return failed(
        operation,
        result.cause,
        "We couldn’t tell whether this was saved. Check the page before you try again.",
      );
    }

    default: {
      return result satisfies never;
    }
  }
}

export function answerFound<Found, Block extends string>(
  operation: string,
  result:
    | { readonly outcome: "found"; readonly found: Found }
    | { readonly outcome: "blocked"; readonly reason: Block }
    | NotFound
    | Unavailable,
  unread: string,
) {
  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "unavailable": {
      return failed(operation, result.cause, unread);
    }

    case "blocked": {
      return NextResponse.json(
        { state: "blocked", reason: result.reason },
        { headers: NO_STORE },
      );
    }

    case "found": {
      return NextResponse.json(
        { state: "found", found: result.found },
        { headers: NO_STORE },
      );
    }

    default: {
      return result satisfies never;
    }
  }
}

export function answerChange<
  Refusal extends string,
  Block extends string = PolicyBlock,
>(
  operation: string,
  result: ChangeResult<
    { readonly outcome: "applied" | "exact_replay" },
    Refusal,
    Block
  >,
  words: {
    refused: Record<Refusal, string>;
    stale: string;
    blocked: Record<Block, string>;
  },
) {
  switch (result.outcome) {
    case "invalid": {
      if (!result.reason) {
        return answerFailure(operation, { outcome: "invalid" }, words.blocked);
      }

      const said = words.refused[result.reason];

      return refuse(
        422,
        result.reason,
        result.line === undefined ? said : `Line ${result.line}: ${said}`,
      );
    }

    case "stale": {
      return refuse(409, "stale", words.stale);
    }

    case "applied":
    case "exact_replay": {
      return NextResponse.json(result, { headers: NO_STORE });
    }

    case "semantic_conflict":
    case "blocked":
    case "not_permitted_or_not_found":
    case "unavailable":
    case "unconfirmed": {
      return answerFailure(operation, result, words.blocked);
    }

    default: {
      return result satisfies never;
    }
  }
}
