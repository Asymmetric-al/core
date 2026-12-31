import {
  columnWait,
  createColumnReader,
  dateProposal,
  holdsIdentifier,
  offeredBlankTokens,
  withoutExamples,
} from "@asym/lib/import/cells";
import type { ColumnWait } from "@asym/lib/import/cells";

import {
  hasToken,
  repeatedRestrictions,
  risksRestriction,
} from "./column-labels";
import type { LeftOutReason } from "./column-labels";
import { givenRulesSchema } from "./column-schemas";
import type { GivenRules, SentRules } from "./column-schemas";
import { readAs, restrictionFor, restrictionKeys } from "./column-use";
import type { PeopleField } from "./import-owners";
import type { GivenColumn, ImportColumn } from "./import-records";
import { lockedColumnLabel } from "./import-words";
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
  readonly chosen?: boolean | undefined;
  readonly reason?: LeftOutReason | undefined;
}

export interface ColumnsNamed {
  readonly columns?: readonly number[];
  readonly fields?: readonly string[];
}

export interface ColumnsRefused {
  readonly code: OutcomeCode;
  readonly present?: ColumnsNamed;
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

function keepHiddenBlanks(
  stored: readonly string[],
  chosen: GivenRules,
  fieldKind: PeopleField["kind"],
) {
  const offered = offeredBlankTokens(readAs(fieldKind));
  const tokens = chosen.blankTokens ?? [];
  const kept: string[] = [];

  for (const token of stored) {
    if (fieldKind === "restriction" && risksRestriction(token)) {
      continue;
    }

    if (
      (!hasToken(offered, token) || hasToken(tokens, token)) &&
      !hasToken(kept, token)
    ) {
      kept.push(token);
    }
  }

  for (const token of tokens) {
    if (!hasToken(kept, token)) {
      kept.push(token);
    }
  }

  return givenRulesSchema.safeParse({ ...chosen, blankTokens: kept }).data;
}

function decidedColumn(
  column: ImportColumn,
  { field, rules: given = {}, chosen = false, reason }: ColumnChoice,
  fieldKind: PeopleField["kind"] | undefined,
  hidden: boolean,
  isDraft: boolean,
): GivenColumn | OutcomeCode {
  const { rules: _, chosen: __, reason: ___, ...rest } = column;

  if (field === null || fieldKind === undefined) {
    const { examples: ____, found, ...other } = rest;

    const withoutCells =
      found === undefined ? other : { ...other, found: withoutExamples(found) };

    const leftOut = isDraft ? rest : withoutCells;

    return reason === undefined || column.refused !== undefined
      ? { ...leftOut, field }
      : { ...leftOut, field, reason };
  }

  const kind = readAs(fieldKind);

  const known =
    chosen || field !== column.proposed ? { ...rest, chosen: true } : rest;

  const found = findingsOf(column);

  const chosenRules =
    hidden && column.field === field && column.rules?.blankTokens !== undefined
      ? keepHiddenBlanks(column.rules.blankTokens, given, fieldKind)
      : given;

  if (chosenRules === undefined) {
    return "request_refused";
  }

  const rules = usedRules(column, kind, chosenRules);

  const wait = columnWait({
    isRefused: column.refused !== undefined,
    kind,
    found,
    rules: rules && {
      ...rules,
      override: rules.override && { ...rules.override, by: "", at: "" },
    },
  });

  if (wait !== undefined && !isDraft) {
    return WAIT_CODES[wait];
  }

  if (kind === "date" && !isOffered(column, given)) {
    return "request_refused";
  }

  return rules === undefined ? { ...known, field } : { ...known, field, rules };
}

const isUndecided = (
  { empty, refused }: ImportColumn,
  choice: ColumnChoice | undefined,
) =>
  !empty &&
  (choice === undefined ||
    (choice.field === null &&
      choice.reason === undefined &&
      refused === undefined));

function whyNotUsable(
  columns: readonly ImportColumn[],
  given: ReadonlyMap<number, ColumnChoice>,
  fields: readonly PeopleField[],
  editable: ReadonlySet<string>,
  isDraft: boolean,
): ColumnsRefused | undefined {
  const labels = new Map(
    fields.map((field) => [
      field.key,
      editable.has(field.key) ? field.label : lockedColumnLabel(field),
    ]),
  );

  const undecided = columns.filter((column) =>
    isUndecided(column, given.get(column.column)),
  );

  if (undecided.length > 0) {
    return {
      code: "columns_not_confirmed",
      present: { columns: undecided.map(({ column }) => column) },
    };
  }

  const matched = columns.flatMap((column) => {
    const field = given.get(column.column)?.field ?? null;

    return field === null ? [] : [{ ...column, field }];
  });

  if (matched.some(({ refused }) => refused !== undefined)) {
    return { code: "column_refused" };
  }

  const unknown = matched.filter(({ field }) => !labels.has(field));

  if (unknown.length > 0) {
    return {
      code: "columns_not_confirmed",
      present: { columns: unknown.map(({ column }) => column) },
    };
  }

  const named = (
    code: OutcomeCode,
    found: readonly { readonly column: number; readonly field: string }[],
  ) => ({
    code,
    present: {
      columns: found.map(({ column }) => column),
      fields: [...new Set(found.map(({ field }) => labels.get(field) ?? ""))],
    },
  });

  const locked = matched.filter(({ field }) => !editable.has(field));

  if (locked.length > 0) {
    return named("field_not_editable", locked);
  }

  if (isDraft) {
    return undefined;
  }

  const shared = matched.filter(({ column, field }) =>
    matched.some((other) => other.field === field && other.column !== column),
  );

  return shared.length > 0 ? named("columns_not_confirmed", shared) : undefined;
}

interface DecidedHow {
  readonly closed: ReadonlySet<number>;
  readonly hidden?: boolean;
  readonly isDraft?: boolean;
}

export function decidedColumns(
  columns: readonly ImportColumn[],
  choices: readonly ColumnChoice[],
  fields: readonly PeopleField[],
  editable: ReadonlySet<string>,
  { closed, hidden = false, isDraft = false }: DecidedHow,
): { readonly columns: readonly GivenColumn[] } | ColumnsRefused {
  const given = new Map(choices.map((choice) => [choice.column, choice]));
  const kinds = new Map(fields.map(({ key, kind }) => [key, kind]));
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

  const restrictions = restrictionKeys(fields);

  const [repeated] = repeatedRestrictions(columns, (column) =>
    restrictionFor(column, restrictions),
  );

  if (repeated !== undefined && !isDraft) {
    return {
      code: "restriction_repeated",
      present: { columns: repeated.map(({ column }) => column) },
    };
  }

  const asked = isDraft
    ? columns.filter(({ column }) => given.has(column))
    : columns;

  const changed = asked.flatMap((column) => {
    const key = restrictionFor(column, restrictions);

    const isBroken =
      key === undefined
        ? closed.has(column.column) && !column.empty
        : !restrictions.has(key) ||
          given.get(column.column)?.field !== key ||
          !editable.has(key);

    return isBroken ? [column.column] : [];
  });

  if (changed.length > 0) {
    return {
      code: "restriction_required",
      present: { columns: changed },
    };
  }

  const refused = whyNotUsable(asked, given, fields, editable, isDraft);

  if (refused !== undefined) {
    return refused;
  }

  const decided: GivenColumn[] = [];

  for (const column of columns) {
    const sent = given.get(column.column);

    if (sent === undefined && isDraft) {
      decided.push(column);
      continue;
    }

    const choice = sent ?? { column: column.column, field: null };

    const next = decidedColumn(
      column,
      choice,
      choice.field === null ? undefined : kinds.get(choice.field),
      hidden,
      isDraft,
    );

    if (!(next instanceof Object)) {
      return { code: next };
    }

    if (next.field !== null && restrictions.has(next.field)) {
      if (next.rules?.blankTokens?.some(risksRestriction)) {
        return {
          code: "restriction_blank",
          present: { columns: [next.column] },
        };
      }

      decided.push({ ...next, restrictionField: next.field });
    } else {
      decided.push(next);
    }
  }

  return { columns: decided };
}
