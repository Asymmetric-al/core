import {
  columnWait,
  createColumnReader,
  dateProposal,
  holdsIdentifier,
} from "@asym/lib/import/cells";
import type { ColumnWait } from "@asym/lib/import/cells";

import type { GivenRules, SentRules } from "./column-schemas";
import { readAs } from "./column-use";
import type { PeopleField } from "./import-owners";
import type { GivenColumn, ImportColumn } from "./import-records";
import type { OutcomeCode } from "./outcome-codes";

const NOTHING_FOUND = createColumnReader().found();

const WAIT_CODES = {
  refused: "column_refused",
  doubtful: "column_doubtful",
  date_format: "date_format_needed",
  country: "phone_country_needed",
} as const satisfies Readonly<Record<ColumnWait, OutcomeCode>>;

export interface ColumnChoice {
  readonly column: number;
  readonly field: string | null;
  readonly rules?: GivenRules | undefined;
}

export const findingsOf = ({ found }: Pick<ImportColumn, "found">) =>
  found ?? NOTHING_FOUND;

function usedRules(
  { found, refused, rules: stored }: ImportColumn,
  kind: string,
  { dateFormat, country, blankTokens, override }: GivenRules,
): SentRules | undefined {
  const isDoubtful =
    findingsOf({ found }).doubt !== null && refused === undefined;

  const reason =
    override !== undefined && "kept" in override
      ? stored?.override?.reason
      : override?.reason;

  const used: {
    -readonly [Rule in keyof SentRules]: SentRules[Rule];
  } = {};

  if (kind === "date" && dateFormat !== undefined) {
    used.dateFormat = dateFormat;
  }

  if (kind === "phone" && country !== undefined) {
    used.country = country;
  }

  if (blankTokens !== undefined && blankTokens.length > 0) {
    used.blankTokens = blankTokens;
  }

  if (isDoubtful && reason !== undefined) {
    used.override = { reason };
  }

  return Object.keys(used).length === 0 ? undefined : used;
}

const isOffered = (column: ImportColumn, { dateFormat }: GivenRules) => {
  const { choices } = dateProposal(findingsOf(column).dates);

  return (
    dateFormat === undefined ||
    choices.length === 0 ||
    choices.some(({ format }) => format === dateFormat)
  );
};

function decidedColumn(
  column: ImportColumn,
  { field, rules: given = {} }: ColumnChoice,
  kind: string | undefined,
): GivenColumn | OutcomeCode {
  const { rules: _, ...known } = column;

  if (field === null || kind === undefined) {
    return { ...known, field };
  }

  const found = findingsOf(column);
  const rules = usedRules(column, kind, given);

  const wait = columnWait({
    isRefused: column.refused !== undefined,
    kind,
    found,
    rules: rules && {
      ...rules,
      override: rules.override && { ...rules.override, by: "", at: "" },
    },
  });

  if (wait !== undefined) {
    return WAIT_CODES[wait];
  }

  if (kind === "date" && !isOffered(column, given)) {
    return "request_refused";
  }

  return rules === undefined ? { ...known, field } : { ...known, field, rules };
}

export function decidedColumns(
  columns: readonly ImportColumn[],
  choices: readonly ColumnChoice[],
  fields: readonly PeopleField[],
):
  | { readonly columns: readonly GivenColumn[] }
  | { readonly code: OutcomeCode } {
  const given = new Map(choices.map((choice) => [choice.column, choice]));
  const kinds = new Map(fields.map(({ key, kind }) => [key, readAs(kind)]));
  const known = new Set(columns.map(({ column }) => column));

  if (
    given.size !== choices.length ||
    choices.some(({ column }) => !known.has(column))
  ) {
    return { code: "columns_not_confirmed" };
  }

  if (
    choices.some(
      ({ rules }) =>
        rules?.override !== undefined &&
        "reason" in rules.override &&
        holdsIdentifier(rules.override.reason) !== undefined,
    )
  ) {
    return { code: "reason_not_usable" };
  }

  const decided: GivenColumn[] = [];

  for (const column of columns) {
    const choice = given.get(column.column);

    if (choice === undefined && !column.empty) {
      return { code: "columns_not_confirmed" };
    }

    const { field } = choice ?? { field: null };

    if (field !== null && column.refused !== undefined) {
      return { code: "column_refused" };
    }

    if (field !== null && field !== column.proposed) {
      return { code: "columns_not_confirmed" };
    }

    const next = decidedColumn(
      column,
      choice ?? { column: column.column, field },
      field === null ? undefined : kinds.get(field),
    );

    if (!(next instanceof Object)) {
      return { code: next };
    }

    decided.push(next);
  }

  return { columns: decided };
}
