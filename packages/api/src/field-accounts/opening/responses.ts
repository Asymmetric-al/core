import { NextResponse } from "next/server";

import { NO_STORE, failed, notFound, refuse } from "../responses";

import type { openingOperations } from "./operations";

export const NOT_FOUND =
  "These Field Accounts weren’t found. Reload the page and try again.";

type SaveResult = Awaited<
  ReturnType<ReturnType<typeof openingOperations>["prepareOpening"]>
>;

export function answerSave(
  operation: string,
  result: SaveResult,
  words: Readonly<
    Record<"invalid" | "stale" | "blocked" | "unconfirmed", string>
  >,
) {
  if (result.outcome === "not_permitted_or_not_found") {
    return notFound(NOT_FOUND);
  }

  if (result.outcome === "invalid") {
    return refuse(400, "invalid", words.invalid);
  }

  if (result.outcome === "stale" || result.outcome === "blocked") {
    return refuse(409, result.outcome, words[result.outcome]);
  }

  if (result.outcome === "semantic_conflict") {
    return refuse(
      409,
      "semantic_conflict",
      "This request was already used for something else. Reload the page and try again.",
    );
  }

  if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
    return failed(operation, result.cause, words.unconfirmed);
  }

  return NextResponse.json(result, { headers: NO_STORE });
}
