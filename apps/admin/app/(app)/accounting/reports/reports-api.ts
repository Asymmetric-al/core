import {
  linesQuery,
  reportAnswerSchema,
  reportGapsAnswerSchema,
  reportLinesAnswerSchema,
} from "@asym/api/admin/accounting/reports-answer";
import type {
  AccountingReport,
  Behind,
  ReportLine,
} from "@asym/api/admin/accounting/reports-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "../accounting-api";

import { readRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/reports";

const REPORTS_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "reports"] as const;

export interface ReportPlace {
  legalEntityId: string;
  firstMonth: string | null;
  lastMonth: string | null;
}

export const reportQueryKey = ({
  legalEntityId,
  firstMonth,
  lastMonth,
}: ReportPlace) =>
  [
    ...REPORTS_QUERY_KEY,
    "report",
    legalEntityId,
    firstMonth,
    lastMonth,
  ] as const;

export const gapsQueryKey = (legalEntityId: string, lastMonth: string) =>
  [...REPORTS_QUERY_KEY, "gaps", legalEntityId, lastMonth] as const;

type Marked = Pick<AccountingReport, "legalEntityId" | "mark" | "lastMonth">;

export const linesQueryKey = (
  { legalEntityId, mark, lastMonth }: Marked,
  behind: Behind,
) =>
  [
    ...REPORTS_QUERY_KEY,
    "lines",
    legalEntityId,
    mark,
    lastMonth,
    behind,
  ] as const;

function addressOf(
  path: string,
  given: Record<string, string | null | undefined>,
) {
  const query = new URLSearchParams();

  for (const [name, value] of Object.entries(given)) {
    if (value !== null && value !== undefined) {
      query.set(name, value);
    }
  }

  return `${ROUTE}${path}?${query}`;
}

export function loadReport(
  { legalEntityId, firstMonth, lastMonth }: ReportPlace,
  signal?: AbortSignal,
) {
  return readRoute(
    () =>
      ownApiFetch(addressOf("", { legalEntityId, firstMonth, lastMonth }), {
        signal,
      }),
    reportAnswerSchema,
    {
      refused: "This report couldn’t be read.",
      unread: "Check your connection and try again.",
    },
  );
}

export async function loadGaps(
  legalEntityId: string,
  lastMonth: string,
  signal?: AbortSignal,
) {
  const words = "What’s missing couldn’t be read.";

  const { gaps } = await readRoute(
    () =>
      ownApiFetch(addressOf("/gaps", { legalEntityId, lastMonth }), {
        signal,
      }),
    reportGapsAnswerSchema,
    { refused: words, unread: words },
  );

  return gaps;
}

export async function loadLines(
  report: Marked,
  behind: Behind,
  after: Pick<ReportLine, "entryId" | "ordinal"> | null,
  signal?: AbortSignal,
) {
  const words = "The lines couldn’t be read.";

  const { page } = await readRoute(
    () =>
      ownApiFetch(
        addressOf("/lines", {
          legalEntityId: report.legalEntityId,
          ...linesQuery(report, behind, after ?? undefined),
        }),
        { signal },
      ),
    reportLinesAnswerSchema,
    { refused: words, unread: words },
  );

  return page;
}

const hasStatus = (error: Error | null, status: number) =>
  error !== null && "status" in error && error.status === status;

export const isRefused = (error: Error | null) => hasStatus(error, 422);

export const isReportChanged = (error: Error | null) => hasStatus(error, 409);
