import {
  OPENING_CENTS_LIMIT,
  OPENING_LINE_LIMIT,
  OPENING_TEXT_LIMITS,
} from "@asym/api/admin/accounting/opening-package";
import type { OpeningLine } from "@asym/api/admin/accounting/opening-package";
import {
  CSV_RECORD_SEPARATOR,
  csvSafeCell,
  startsFormula,
} from "@asym/lib/csv";
import { checkImportFile, importProfiles } from "@asym/lib/import/profiles";
import { proposeSeparator, readText } from "@asym/lib/import/text";
import type { ImportTextRow } from "@asym/lib/import/text";
import { z } from "zod";

import { centsOf, plainAmount } from "./amounts";
import { hasText } from "./chart-words";
import { oneLine } from "./entries-words";

const HEADINGS = {
  account: "Account",
  fund: "Fund",
  debit: "Debit",
  credit: "Credit",
  closingDebit: "Old books debit",
  closingCredit: "Old books credit",
  source: "Source",
  reason: "Reason",
  purpose: "Purpose",
  endsOn: "Ends on",
  dateAlone: "Date alone ends it",
  perpetual: "Kept forever",
  gift: "Gift in Asym",
  giftReference: "Gift in your records",
  evidence: "Evidence",
  fundId: "Fund ID",
} as const;

type Column = keyof typeof HEADINGS;

const COLUMNS: readonly Column[] = [
  "account",
  "fund",
  "debit",
  "credit",
  "closingDebit",
  "closingCredit",
  "source",
  "reason",
  "purpose",
  "endsOn",
  "dateAlone",
  "perpetual",
  "gift",
  "giftReference",
  "evidence",
  "fundId",
];

export const OPENING_HEADINGS = COLUMNS.map((column) => HEADINGS[column]);

const PROFILE = importProfiles.current("opening-lines");

const TOO_LONG = `This file has more than ${OPENING_LINE_LIMIT} lines.`;

export const OPENING_FILE_BYTES = PROFILE.maxFileBytes.csv;

export interface OpeningNames {
  readonly funds: readonly {
    readonly fundId: string;
    readonly fundName: string;
  }[];
  readonly files: readonly {
    readonly fileId: string;
    readonly label: string;
  }[];
}

export interface OpeningRowProblem {
  readonly row: number;
  readonly message: string;
}

export type OpeningFileRead =
  | { readonly state: "unreadable"; readonly message: string }
  | {
      readonly state: "problems";
      readonly problems: readonly OpeningRowProblem[];
    }
  | { readonly state: "read"; readonly lines: readonly OpeningLine[] };

const unreadable = (message: string): OpeningFileRead => ({
  state: "unreadable",
  message,
});

const nameKey = (text: string) => oneLine(text).toLowerCase();

const isId = (text: string) => z.guid().safeParse(text).success;

const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u;

const US = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u;

function dayOf(text: string) {
  const [, year, month, day] = ISO.exec(text) ?? [];
  const [, usMonth, usDay, usYear] = US.exec(text) ?? [];

  const written = [
    year ?? usYear,
    (month ?? usMonth)?.padStart(2, "0"),
    (day ?? usDay)?.padStart(2, "0"),
  ].join("-");

  return z.iso.date().safeParse(written).data ?? null;
}

const isMarked = (text: string) =>
  text.startsWith("'") && startsFormula(text.replace(/^'+/u, ""));

const cellOf = (text: string) => {
  const shown = text.trim();

  return isMarked(shown) ? shown.slice(1).trim() : shown;
};

const written = (text: string) =>
  csvSafeCell(isMarked(text) ? `'${text}` : text);

export const sideOf = (debit: string, credit: string) => {
  if (!debit.trim() && !credit.trim()) {
    return null;
  }

  const given = (text: string) => (text.trim() ? centsOf(text) : 0);
  const [out, back] = [given(debit), given(credit)];

  return out === null ||
    back === null ||
    (out !== 0 && back !== 0) ||
    Math.max(out, back) > OPENING_CENTS_LIMIT
    ? undefined
    : out - back;
};

const AMOUNT =
  "Enter an amount such as 1250.00, as a debit or as a credit but not both.";

function lineOf(
  textOf: (column: Column) => string,
  hasDateChoice: boolean,
  names: OpeningNames,
  say: (message: string) => void,
): OpeningLine {
  const amount = (debit: Column, credit: Column) => {
    const cents = sideOf(textOf(debit), textOf(credit));

    if (cents === undefined) {
      say(`${HEADINGS[debit]} and ${HEADINGS[credit]}: ${AMOUNT}`);
    }

    return cents ?? null;
  };

  const words = (column: Column, limit: number) => {
    const text = oneLine(textOf(column));

    if (text && !hasText(text, limit)) {
      say(`${HEADINGS[column]}: use ${limit} characters or fewer.`);
    }

    return text || null;
  };

  const named = (column: Column, found: readonly string[]) => {
    const text = oneLine(textOf(column));
    const [only, ...others] = found;

    if (text && (only === undefined || others.length > 0)) {
      say(
        only === undefined
          ? `${HEADINGS[column]}: “${text}” isn’t in Asym by that name.`
          : `${HEADINGS[column]}: more than one is called “${text}”. Choose it on the page instead.`,
      );
    }

    return text && others.length === 0 ? (only ?? null) : null;
  };

  const endsOn = oneLine(textOf("endsOn"));
  const lastDay = endsOn ? dayOf(endsOn) : null;

  if (endsOn && lastDay === null) {
    say("Ends on: write the date as 2027-12-31.");
  }

  const yesOrNo = (column: Column) => {
    const answer = nameKey(textOf(column));

    if (!["", "yes", "no"].includes(answer)) {
      say(`${HEADINGS[column]}: write yes or no.`);
    }

    return answer ? answer === "yes" : null;
  };

  const dateAlone = yesOrNo("dateAlone");

  if (dateAlone && !endsOn) {
    say(`${HEADINGS.dateAlone}: write that date under “${HEADINGS.endsOn}”.`);
  }

  const forever = yesOrNo("perpetual");

  const gift = oneLine(textOf("gift"));
  const giftId = isId(gift) ? gift.toLowerCase() : null;

  if (gift && giftId === null) {
    say(
      `${HEADINGS.gift}: write the ID at the end of the gift’s address. How your own records name a gift goes in “${HEADINGS.giftReference}”.`,
    );
  }

  const fundKey = nameKey(textOf("fund"));

  const fundWithId = (fundId: string) => {
    const fund = names.funds.find((one) => one.fundId === fundId.toLowerCase());

    if (!fund) {
      say(
        `${HEADINGS.fundId}: “${fundId}” isn’t a fund you can choose here. Leave it empty and write the fund’s name.`,
      );
    } else if (fundKey && nameKey(fund.fundName) !== fundKey) {
      say(
        `${HEADINGS.fundId}: it belongs to “${fund.fundName}”, not to “${oneLine(textOf("fund"))}”. Correct one of them, or leave ${HEADINGS.fundId} empty.`,
      );
    }

    return fund?.fundId ?? null;
  };

  const givenFundId = oneLine(textOf("fundId"));
  const evidenceKey = nameKey(textOf("evidence"));

  return {
    account: words("account", OPENING_TEXT_LIMITS.account),
    fundId: givenFundId
      ? fundWithId(givenFundId)
      : named(
          "fund",
          names.funds.flatMap(({ fundId, fundName }) =>
            nameKey(fundName) === fundKey ? [fundId] : [],
          ),
        ),
    balance: amount("debit", "credit"),
    closingBalance: amount("closingDebit", "closingCredit"),
    source: words("source", OPENING_TEXT_LIMITS.source),
    reason: words("reason", OPENING_TEXT_LIMITS.reason),
    purpose: words("purpose", OPENING_TEXT_LIMITS.purpose),
    endsOn: lastDay,
    ...(hasDateChoice && { dateAlone: lastDay === null ? null : dateAlone }),
    perpetual: forever ?? (lastDay === null ? null : false),
    giftId,
    giftReference: words("giftReference", OPENING_TEXT_LIMITS.giftReference),
    fileId: named(
      "evidence",
      names.files.flatMap(({ fileId, label }) =>
        nameKey(label) === evidenceKey ? [fileId] : [],
      ),
    ),
  };
}

function columnsOf(
  headings: readonly string[],
):
  | { places: ReadonlyMap<Column, number>; wrong?: never }
  | { places?: never; wrong: string } {
  const places = new Map<Column, number>();

  for (const [place, heading] of headings.entries()) {
    const key = nameKey(cellOf(heading));
    const column = COLUMNS.find((one) => nameKey(HEADINGS[one]) === key);

    if (!key) {
      continue;
    }

    if (column === undefined) {
      return {
        wrong: `Asym doesn’t know the column “${oneLine(heading)}”. Use the headings of the file you can download here.`,
      };
    }

    if (places.has(column)) {
      return { wrong: `The column “${HEADINGS[column]}” is there twice.` };
    }

    places.set(column, place);
  }

  const missing = (["account", "fund", "debit", "credit"] as const).filter(
    (column) => !places.has(column),
  );

  return missing.length > 0
    ? {
        wrong: `The first row must hold the headings. Missing: ${missing.map((column) => HEADINGS[column]).join(", ")}.`,
      }
    : { places };
}

export function readOpeningFile(
  bytes: Uint8Array,
  names: OpeningNames,
): OpeningFileRead {
  const check = checkImportFile(
    PROFILE,
    { type: "csv", sizeBytes: bytes.byteLength },
    [],
  );

  if (!check.ok) {
    return unreadable("This file is larger than 2 MB.");
  }

  const source = { sourceRef: "opening-lines", sourceDigest: "", bytes };
  const separator = proposeSeparator(source, { fileType: check.type });

  if (!separator.ok) {
    return unreadable(
      "Asym can’t read the letters in this file. Save it as CSV with UTF-8 and try again.",
    );
  }

  const text = readText(
    source,
    { separator: separator.value ?? ",", headerRow: 1 },
    check.target,
  );

  if (!text.ok) {
    return unreadable(
      text.code === "rows_exceeded"
        ? TOO_LONG
        : "Asym can’t read this file. Save it as CSV with UTF-8 and try again.",
    );
  }

  const { places, wrong } = columnsOf(
    text.value.columns.map(({ header }) => header),
  );

  if (places === undefined) {
    return unreadable(wrong);
  }

  if (text.value.rows.length > OPENING_LINE_LIMIT) {
    return unreadable(TOO_LONG);
  }

  if (text.value.rows.length === 0) {
    return unreadable("This file has headings but no lines.");
  }

  const problems: OpeningRowProblem[] = [];

  const lines = text.value.rows.map(
    ({ ordinal, cells, malformedColumns }: ImportTextRow) => {
      const say = (message: string) => {
        problems.push({ row: ordinal, message });
      };

      if (
        malformedColumns.length > 0 ||
        cells.slice(text.value.columns.length).some((cell) => cell.trim())
      ) {
        say(
          "This row has more cells than there are headings, or a quotation mark in the wrong place.",
        );
      }

      return lineOf(
        (column) => cellOf(cells[places.get(column) ?? -1] ?? ""),
        places.has("dateAlone"),
        names,
        say,
      );
    },
  );

  return problems.length > 0
    ? { state: "problems", problems }
    : { state: "read", lines };
}

const amounts = (cents: number | null) => {
  if (cents === null) {
    return ["", ""];
  }

  return cents < 0 ? ["", plainAmount(-cents)] : [plainAmount(cents), ""];
};

const yesOrNoOf = (answer: boolean | null) => {
  if (answer === null) {
    return "";
  }

  return answer ? "yes" : "no";
};

export function openingFileOf(
  lines: readonly OpeningLine[],
  { funds, files }: OpeningNames,
) {
  const rows = lines.map((line) => [
    line.account,
    funds.find(({ fundId }) => fundId === line.fundId)?.fundName,
    ...amounts(line.balance),
    ...amounts(line.closingBalance),
    line.source,
    line.reason,
    line.purpose,
    line.endsOn,
    yesOrNoOf(line.dateAlone ?? null),
    yesOrNoOf(line.perpetual),
    line.giftId,
    line.giftReference,
    files.find(({ fileId }) => fileId === line.fileId)?.label,
    line.fundId,
  ]);

  return (
    [OPENING_HEADINGS, ...rows]
      .map((row) => row.map((cell) => written(cell ?? "")).join(","))
      .join(CSV_RECORD_SEPARATOR) + CSV_RECORD_SEPARATOR
  );
}
