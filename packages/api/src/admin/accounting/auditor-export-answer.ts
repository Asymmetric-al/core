import { BLOCKED } from "./answer";

import type { PolicyBlock } from "./answer";
import type { PeriodState } from "./periods-answer";

export const AUDITOR_EXPORT_DIGEST_HEADER = "x-asym-sha256";

export const AUDITOR_EXPORT_REFUSALS = [
  "books_not_started",
  "year_unknown",
  "year_not_closed",
  "export_changed",
  "names_not_kept",
] as const;

export type AuditorExportRefusal = (typeof AUDITOR_EXPORT_REFUSALS)[number];

export const AUDITOR_EXPORT_REFUSED: Record<AuditorExportRefusal, string> = {
  books_not_started:
    "This legal entity has no books in Asym yet, so there is no year to export.",
  year_unknown: "Your books don’t have this fiscal year. Choose another one.",
  year_not_closed:
    "The file can be made once every month of the year is hard closed and up to date.",
  export_changed:
    "This year was reopened or closed again while the file was made, so nothing was downloaded. Try again when the year is closed.",
  names_not_kept:
    "This year was closed before Asym kept the names an auditor needs. Reopen its last month and hard close it again. Then download the file.",
};

export const AUDITOR_EXPORT_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started:
    "Start accounting setup before you make a file for your auditor.",
};

export const AUDITOR_EXPORT_NOT_MADE =
  "The file couldn’t be made, so nothing was downloaded. Try again.";

const MONTH = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

const STATE_WORDS: Record<PeriodState, string> = {
  open: "open",
  soft_closed: "soft closed",
  hard_closed: "out of date, close it again",
};

export const missingMonthWords = (
  months: readonly { period_start: string; state: PeriodState }[],
) =>
  months.length === 0
    ? []
    : [
        `Still to do: ${months
          .map(
            ({ period_start: start, state }) =>
              `${MONTH.format(new Date(start))} (${STATE_WORDS[state]})`,
          )
          .join("; ")}.`,
      ];

export const AUDITOR_EXPORT_FAULTS = [
  "entries_differ",
  "lines_differ",
  "funds_unbalanced",
  "next_year_differs",
  "restrictions_differ",
  "regions_differ",
] as const;

export type AuditorExportFault = (typeof AUDITOR_EXPORT_FAULTS)[number];

export const AUDITOR_EXPORT_CHECKED: Record<AuditorExportFault, string> = {
  entries_differ:
    "Every entry has equal debits and credits, and its amount is the sum of its debits.",
  lines_differ: "The lines add up to the trial balance.",
  funds_unbalanced: "Debits equal credits in every fund.",
  next_year_differs:
    "The balances at the end of the year are the ones the next year starts with.",
  restrictions_differ:
    "The donor restrictions add up to the net assets with donor restrictions of each fund.",
  regions_differ: "The totals by region add up to the lines that have one.",
};

export const AUDITOR_EXPORT_FAULT_WORDS: Record<AuditorExportFault, string> = {
  entries_differ: "An entry doesn’t match its own lines.",
  lines_differ: "The lines don’t add up to the trial balance.",
  funds_unbalanced: "Debits and credits aren’t equal in every fund.",
  next_year_differs:
    "The balances at the end of the year aren’t the ones the next year starts with.",
  restrictions_differ:
    "The donor restrictions don’t add up to the net assets with donor restrictions.",
  regions_differ: "The totals by region don’t add up to the lines.",
};

export const auditorExportFaultWords = (
  faults: readonly AuditorExportFault[],
) =>
  [
    "Asym checked the year and found that it doesn’t add up, so no file was made.",
    ...faults.map((fault) => AUDITOR_EXPORT_FAULT_WORDS[fault]),
    "Contact support before you give your auditor any figures.",
  ].join(" ");
