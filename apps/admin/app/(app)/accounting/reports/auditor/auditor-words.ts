import { fiscalYears, lastCloseOf } from "../../periods-words";

import type {
  AccountingPeriods,
  Period,
  PeriodChange,
} from "@asym/api/admin/accounting/periods-answer";

export const FILE_HOLDS = [
  "The trial balance, every entry and every line, with who posted and who approved it",
  "The accounts and funds, and what changed in them during the year",
  "Donor restrictions: what each fund started with, took in, released and has left",
  "Each finished bank statement, what was still open, and what somebody accepted when the bank changed it later",
  "Who closed or reopened each month, when and why, and what they confirmed",
  "The opening balances, the accounting policy, and a list of the evidence files",
] as const;

export const BEFORE_SENDING = [
  "It has reasons, references and names of files exactly as your staff typed them. Read them through before you send the file.",
  "It has no donor names, tax numbers, bank account numbers or card numbers, unless somebody typed one.",
  "A missionary’s fund has no name in it, its costs don’t say the region, and what donors gave it for is withheld.",
  "Asym has no report from a service auditor (SOC 1). Your auditor tests the file itself.",
] as const;

const needOf = ({ state }: Period) => {
  if (state === "open") {
    return "is open. Soft close it, then close it for good.";
  }

  return state === "soft_closed"
    ? "is soft closed. Close it for good."
    : "is out of date, because an earlier month was reopened. Close it again.";
};

export interface ExportYear {
  readonly start: string;
  readonly end: string;
  readonly booksStart: string | null;
  readonly lastClose: PeriodChange | null;
  readonly over: boolean;
  readonly missing: readonly { start: string; need: string }[];
}

export function exportYears(shown: AccountingPeriods): ExportYear[] {
  const { current, earlier } = fiscalYears(shown);

  return [current, ...earlier].flatMap((year) => {
    const first = year?.periods[0];
    const last = year?.periods.at(-1);

    return year && first && last
      ? [
          {
            start: year.start,
            end: last.periodEnd,
            booksStart:
              first.periodStart === year.start ? null : first.periodStart,
            lastClose: lastCloseOf(year.periods),
            over: last.periodEnd < shown.today,
            missing: year.periods.flatMap((period) =>
              period.state === "hard_closed" && !period.outOfDate
                ? []
                : { start: period.periodStart, need: needOf(period) },
            ),
          },
        ]
      : [];
  });
}
