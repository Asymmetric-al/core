import {
  accountingReportRow,
  beforeOpeningRow,
  reportGapsRow,
  reportRefusedRow,
} from "./reports-rows";
import { setupNotStartedRow } from "./policy-rows";
import { booksNotStartedRow } from "./releases-rows";
import {
  NOT_FOUND,
  SETUP_NOT_STARTED,
  readFailureOf,
  refusalOf,
} from "./service-answers";

import type { Json } from "@asym/database/types";
import type {
  AccountingReport,
  BeforeOpening,
  ReportAnswer,
  ReportGaps,
  ReportGapsAnswer,
  ReportRefusal,
} from "./reports-answer";
import type { NotFound, PolicyBlocked, Unavailable } from "./service-answers";

type Refused = { readonly outcome: "refused"; readonly reason: ReportRefusal };

type ReportRefused =
  | Refused
  | { readonly outcome: "books_not_started" }
  | PolicyBlocked
  | NotFound;

export type ReportResult =
  | { readonly outcome: "found"; readonly report: AccountingReport }
  | { readonly outcome: "before_opening"; readonly books: BeforeOpening }
  | ReportRefused
  | Unavailable;

export type ReportPartResult<Part> =
  | ({ readonly outcome: "found" } & Part)
  | ReportRefused
  | Unavailable;

export type ReadAnswer<Answer> =
  | { readonly outcome: "answered"; readonly answer: Answer }
  | Refused
  | NotFound
  | Unavailable;

interface DatabaseAnswer {
  readonly data: Json;
  readonly error: { code: string; hint: string } | null;
}

export function reportRefusalOf(data: Json): ReportRefused | null {
  const refusal = refusalOf(data);

  if (refusal) {
    return refusal;
  }

  if (setupNotStartedRow.safeParse(data).success) {
    return SETUP_NOT_STARTED;
  }

  if (booksNotStartedRow.safeParse(data).success) {
    return { outcome: "books_not_started" };
  }

  const refused = reportRefusedRow.safeParse(data);

  return refused.success
    ? { outcome: "refused", reason: refused.data.reason }
    : null;
}

export function reportResultOf({ data, error }: DatabaseAnswer): ReportResult {
  if (error) {
    return readFailureOf(error);
  }

  const refusal = reportRefusalOf(data);

  if (refusal) {
    return refusal;
  }

  const early = beforeOpeningRow.safeParse(data);

  if (early.success) {
    return { outcome: "before_opening", books: early.data };
  }

  const row = accountingReportRow.safeParse(data);

  return row.success
    ? { outcome: "found", report: row.data }
    : { outcome: "unavailable", cause: row.error };
}

export function gapsResultOf({
  data,
  error,
}: DatabaseAnswer): ReportPartResult<{ gaps: ReportGaps }> {
  if (error) {
    return readFailureOf(error);
  }

  const refusal = reportRefusalOf(data);

  if (refusal) {
    return refusal;
  }

  const row = reportGapsRow.safeParse(data);

  return row.success
    ? { outcome: "found", gaps: row.data }
    : { outcome: "unavailable", cause: row.error };
}

export function reportAnswerOf(result: ReportResult): ReadAnswer<ReportAnswer> {
  switch (result.outcome) {
    case "found": {
      return {
        outcome: "answered",
        answer: { state: "found", report: result.report },
      };
    }

    case "before_opening": {
      return {
        outcome: "answered",
        answer: { state: "before_opening", books: result.books },
      };
    }

    case "books_not_started": {
      return { outcome: "answered", answer: { state: "books_not_started" } };
    }

    case "blocked": {
      return {
        outcome: "answered",
        answer: { state: "blocked", reason: result.reason },
      };
    }

    case "refused":
    case "not_permitted_or_not_found":
    case "unavailable": {
      return result;
    }

    default: {
      return result satisfies never;
    }
  }
}

export function partAnswerOf<Part, Answer>(
  result: ReportPartResult<Part>,
  found: (part: Part) => Answer,
): ReadAnswer<Answer> {
  switch (result.outcome) {
    case "found": {
      return { outcome: "answered", answer: found(result) };
    }

    case "books_not_started":
    case "blocked": {
      return NOT_FOUND;
    }

    case "refused":
    case "not_permitted_or_not_found":
    case "unavailable": {
      return result;
    }

    default: {
      return result satisfies never;
    }
  }
}

export const gapsAnswerOf = (
  result: ReportPartResult<{ gaps: ReportGaps }>,
): ReadAnswer<ReportGapsAnswer> =>
  partAnswerOf(result, ({ gaps }) => ({ gaps }));
