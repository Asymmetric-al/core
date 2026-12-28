import {
  createDateFindings,
  readDate,
  unreadDate,
  withoutCells,
} from "./dates";
import type { DateFindings, DateFormat, UnreadDate } from "./dates";
import { holdsIdentifier, VALUES_THAT_HOLD_A_COLUMN } from "./identifiers";
import type { IdentifierValue } from "./identifiers";
import {
  createIdFindings,
  createRowNames,
  isScientific,
  isUsableId,
  lostLeadingZeros,
} from "./ids";
import type { FoundRows, IdFindings } from "./ids";

export interface ColumnOverride {
  readonly reason: string;
  readonly by: string;
  readonly at: string;
}

export interface ColumnRules {
  readonly dateFormat?: DateFormat | undefined;
  readonly country?: string | undefined;
  readonly blankTokens?: readonly string[] | undefined;
  readonly override?: ColumnOverride | undefined;
}

export interface ColumnDoubt extends FoundRows {
  readonly kinds: readonly IdentifierValue[];
}

export interface ColumnFindings {
  readonly dates: DateFindings;
  readonly ids: IdFindings;
  readonly doubt: ColumnDoubt | null;
}

export type CellProblem =
  | UnreadDate
  | "decimal_id"
  | "lost_zeros"
  | "scientific_id"
  | "scientific_number"
  | "unusable_id";

export interface CellReading {
  readonly problem?: CellProblem;
  readonly date?: string;
  readonly country?: string;
}

export type ColumnWait = "country" | "date_format" | "doubtful" | "refused";

export const CELL_RULES_VERSION = "5";

const LONGEST_TOKEN = 100;

const COUNTRY_CODE = /^\D*\+/u;

const BLANK_TOKENS = ["N/A", "?", "-"];

export const offeredBlankTokens = (kind: string): readonly string[] =>
  kind === "yes_no" ? [...BLANK_TOKENS, "No"] : BLANK_TOKENS;

const asCompared = (token: string) => token.trim().toLowerCase();

export function createBlankTest(
  tokens: readonly string[] = [],
): (cell: string) => boolean {
  const declared = new Set(tokens.map(asCompared));

  return (cell) => {
    const typed = cell.trim();

    return (
      typed === "" ||
      (declared.size > 0 &&
        typed.length <= LONGEST_TOKEN &&
        declared.has(typed.toLowerCase()))
    );
  };
}

export function createColumnReader({
  kind,
  rules,
}: {
  readonly kind?: string | undefined;
  readonly rules?: ColumnRules | undefined;
} = {}) {
  const isBlank = createBlankTest(rules?.blankTokens);
  const isTrusted = rules?.override !== undefined;
  const readsDates = kind === undefined || kind === "date";
  const readsIds = kind === undefined || kind === "source_id";
  const dates = createDateFindings();
  const ids = createIdFindings();
  const doubtful = createRowNames();
  const kinds = new Set<IdentifierValue>();

  return {
    add(
      cell: string,
      row: number,
      isPartialDate = false,
      hasPadding = false,
    ): void {
      if (isBlank(cell)) {
        return;
      }

      const identifier = isTrusted ? undefined : holdsIdentifier(cell);

      if (identifier !== undefined) {
        doubtful.add(row);
        kinds.add(identifier);

        return;
      }

      if (readsDates && !isPartialDate) {
        dates.add(cell);
      }

      if (readsIds) {
        ids.add(cell, row, hasPadding);
      }
    },

    found(): ColumnFindings {
      const doubt = doubtful.found();

      return {
        dates: dates.found(),
        ids: ids.found(),
        doubt:
          doubt === null || doubt.count < VALUES_THAT_HOLD_A_COLUMN
            ? null
            : { ...doubt, kinds: [...kinds] },
      };
    },
  };
}

const EMPTY_FINDINGS: ColumnFindings = createColumnReader().found();

export function createColumnsReader(
  optionsOf: (column: number) => Parameters<typeof createColumnReader>[0],
) {
  const readers = new Map<number, ReturnType<typeof createColumnReader>>();

  const readerOf = (column: number) => {
    const reader = readers.get(column) ?? createColumnReader(optionsOf(column));
    readers.set(column, reader);

    return reader;
  };

  return {
    add(
      rows: readonly {
        readonly ordinal: number;
        readonly cells: readonly string[];
        readonly paddedColumns?: readonly number[] | undefined;
        readonly partialDates?: readonly number[] | undefined;
      }[],
    ): void {
      for (const { ordinal, cells, partialDates, paddedColumns } of rows) {
        for (const [index, cell] of cells.entries()) {
          if (cell.trim() === "") {
            continue;
          }

          readerOf(index + 1).add(
            cell,
            ordinal,
            partialDates?.includes(index + 1),
            paddedColumns?.includes(index + 1),
          );
        }
      }
    },
    found: (column: number): ColumnFindings =>
      readers.get(column)?.found() ?? EMPTY_FINDINGS,
  };
}

export const withoutExamples = (found: ColumnFindings): ColumnFindings => ({
  ...found,
  dates: withoutCells(found.dates),
});

export const doubtOf = (
  { doubt }: Pick<ColumnFindings, "doubt">,
  rules: ColumnRules | undefined,
): ColumnDoubt | undefined =>
  rules?.override === undefined ? (doubt ?? undefined) : undefined;

export function columnWait({
  isRefused,
  kind,
  found,
  rules,
}: {
  readonly isRefused: boolean;
  readonly kind: string;
  readonly found: ColumnFindings;
  readonly rules: ColumnRules | undefined;
}): ColumnWait | undefined {
  if (isRefused) {
    return "refused";
  }

  if (doubtOf(found, rules) !== undefined) {
    return "doubtful";
  }

  if (
    kind === "date" &&
    rules?.dateFormat === undefined &&
    found.dates.readable > 0
  ) {
    return "date_format";
  }

  return kind === "phone" && rules?.country === undefined
    ? "country"
    : undefined;
}

function tokensInUse(tokens: readonly string[]): readonly string[] {
  const distinct = new Map<string, string>();

  for (const token of tokens) {
    if (token.trim() !== "") {
      distinct.set(asCompared(token), token.trim());
    }
  }

  return [...distinct]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([, token]) => token);
}

export function rulesInUse(
  kind: string | undefined,
  { dateFormat, country, blankTokens = [], override }: ColumnRules = {},
): ColumnRules | undefined {
  if (kind === undefined) {
    return undefined;
  }

  const used: {
    -readonly [Rule in keyof ColumnRules]: ColumnRules[Rule];
  } = {};

  const tokens = tokensInUse(blankTokens);

  if (kind === "date" && dateFormat !== undefined) {
    used.dateFormat = dateFormat;
  }

  if (kind === "phone" && country !== undefined) {
    used.country = country;
  }

  if (tokens.length > 0) {
    used.blankTokens = tokens;
  }

  if (override !== undefined) {
    const { reason, by, at } = override;
    used.override = { reason, by, at };
  }

  return Object.keys(used).length === 0 ? undefined : used;
}

export function createCellReading(
  kind: string,
  { dateFormat, country }: ColumnRules,
  { ids }: Pick<ColumnFindings, "ids">,
): (cell: string, padded?: boolean) => CellReading {
  if (kind === "source_id") {
    const length = ids.lostZeros?.length ?? 0;

    return (cell, padded) => {
      if (padded) {
        return { problem: "lost_zeros" };
      }

      if (isScientific(cell)) {
        return { problem: "scientific_id" };
      }

      if (!isUsableId(cell.trim())) {
        return { problem: "unusable_id" };
      }

      if (ids.decimal !== null) {
        return { problem: "decimal_id" };
      }

      return lostLeadingZeros(cell, length) ? { problem: "lost_zeros" } : {};
    };
  }

  if (kind === "date") {
    return (cell) => {
      const date =
        dateFormat === undefined ? undefined : readDate(cell, dateFormat);

      return date === undefined ? { problem: unreadDate(cell) } : { date };
    };
  }

  if (kind === "phone" || kind === "postal_code") {
    return (cell) => {
      if (isScientific(cell)) {
        return { problem: "scientific_number" };
      }

      return kind === "postal_code" ||
        country === undefined ||
        COUNTRY_CODE.test(cell)
        ? {}
        : { country };
    };
  }

  return () => ({});
}
