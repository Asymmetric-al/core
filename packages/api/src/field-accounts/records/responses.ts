import { NextResponse } from "next/server";

import { NO_STORE, failed, notFound, refuse } from "../responses";

import type {
  FieldRecordResultsResult,
  FieldRecordsHoldResult,
  FieldRecordsPeriodResult,
  FieldRecordsReleaseResult,
} from "./operations";

export const NO_RECORDS = "These records weren’t found.";

type Change = Exclude<
  | FieldRecordResultsResult
  | FieldRecordsHoldResult
  | FieldRecordsPeriodResult
  | FieldRecordsReleaseResult,
  { readonly outcome: "already_released" | "stale" }
>;

export function answerRecordsChange(
  operation: string,
  result: Change,
  words: { readonly invalid: string; readonly missing: string },
) {
  if (result.outcome === "not_permitted_or_not_found") {
    return notFound(words.missing);
  }

  if (result.outcome === "invalid") {
    return refuse(400, "invalid", words.invalid);
  }

  if (result.outcome === "semantic_conflict") {
    return refuse(
      409,
      "semantic_conflict",
      "This request was already used for something else. Reload the page and try again.",
    );
  }

  if (result.outcome === "unavailable") {
    return failed(operation, result.cause, "Nothing was saved. Try again.");
  }

  if (result.outcome === "unconfirmed") {
    return failed(
      operation,
      result.cause,
      "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.",
    );
  }

  return NextResponse.json(result, { headers: NO_STORE });
}
