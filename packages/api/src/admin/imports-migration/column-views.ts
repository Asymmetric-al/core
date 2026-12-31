import {
  dateInWords,
  dateProposal,
  doubtOf,
  holdsIdentifier,
  namesIdColumn,
} from "@asym/lib/import/cells";
import type {
  ColumnFindings,
  ColumnOverride,
  DateFormat,
} from "@asym/lib/import/cells";

import { findingsOf } from "./column-rules";
import { readAs, restrictionFor, restrictionKeys } from "./column-use";
import type { PeopleField } from "./import-owners";
import type {
  FoundImport,
  ImportColumn,
  ImportMapping,
} from "./import-records";
import {
  columnName,
  DATE_FORMAT_WORDS,
  dayIn,
  decimalIds,
  doubtfulColumn,
  idsWithoutZeros,
  LEFT_OUT_WORDS,
  paddedNumbers,
  refusedColumn,
  REPAIR_WORDS,
  shortenedIds,
} from "./import-words";
import type { Advice, ProtectedColumn } from "./import-words";

export interface DatesView {
  readonly proposed: DateFormat | null;
  readonly readable: number;
  readonly differs: boolean;
  readonly choices: readonly {
    readonly format: DateFormat;
    readonly label: string;
    readonly cell: string | null;
    readonly reads: string | null;
    readonly unread: number;
  }[];
}

export interface ReasonView {
  readonly reason: string | null;
  readonly at: string;
  readonly day: string;
  readonly yours: boolean;
}

interface Reader {
  readonly personId: string;
  readonly timeZone: string;
}

export interface OverrideView extends ReasonView {
  readonly column: number;
  readonly header: string | null;
}

export interface RulesView {
  readonly dateFormat?: DateFormat | undefined;
  readonly country?: string | undefined;
  readonly blankTokens?: readonly string[] | undefined;
  readonly override?: ReasonView | undefined;
}

export interface ColumnView extends Omit<
  ImportColumn,
  "found" | "refused" | "rules" | "restrictionField"
> {
  readonly restriction?: string | null | undefined;
  readonly refused?: Advice | undefined;
  readonly doubt?: Advice | undefined;
  readonly dates?: DatesView | undefined;
  readonly rules?: RulesView | undefined;
}

export interface MappingView extends Omit<ImportMapping, "columns"> {
  readonly fileId: string | undefined;
  readonly columns: readonly ColumnView[];
}

export interface IdReportView {
  readonly column: number;
  readonly header: string | null;
  readonly problems: readonly Advice[];
}

function datesView({ dates }: ColumnFindings): DatesView {
  const { proposed, readable, differs, choices } = dateProposal(dates);

  return {
    proposed: proposed ?? null,
    readable,
    differs,
    choices: choices.map(({ format, cell, reads, unread }) => ({
      format,
      label: DATE_FORMAT_WORDS[format],
      cell,
      reads: reads === null ? null : dateInWords(reads),
      unread,
    })),
  };
}

const withoutIdentifier = (text: string): string | null =>
  holdsIdentifier(text) === undefined ? text : null;

const reasonView = (
  { reason, by, at }: ColumnOverride,
  { personId, timeZone }: Reader,
): ReasonView => ({
  reason: withoutIdentifier(reason),
  at,
  day: dayIn(at, timeZone),
  yours: by === personId,
});

export interface LeftOutView {
  readonly column: number;
  readonly header: string | null;
  readonly reason: string;
}

const leftOutBecause = ({ refused, empty, reason }: ImportColumn) => {
  if (refused !== undefined) {
    return "refused";
  }

  return empty ? "empty" : reason;
};

export const leftOutView = (
  { columns, confirmed }: ImportMapping,
  visible: MappingView | undefined,
): readonly LeftOutView[] =>
  columns.flatMap((stored) => {
    const { column, field } = stored;
    const because = leftOutBecause(stored);

    return !confirmed || field !== null || because === undefined
      ? []
      : [
          {
            column,
            header:
              visible?.columns.find((item) => item.column === column)?.header ??
              null,
            reason: LEFT_OUT_WORDS[because],
          },
        ];
  });

export const overridesView = (
  mapping: FoundImport["confirmationMapping"],
  reader: Reader,
  visible: MappingView | undefined,
): readonly OverrideView[] => {
  if (!mapping?.confirmed) {
    return [];
  }

  if (!("version" in mapping)) {
    return mapping.columns.flatMap(({ field, override }) =>
      field === null || override === undefined
        ? []
        : [
            {
              ...override,
              day: dayIn(override.at, reader.timeZone),
              header: null,
              reason: null,
            },
          ],
    );
  }

  return mapping.columns.flatMap(({ column, field, rules }, index) => {
    if (field === null || rules?.override === undefined) {
      return [];
    }

    const shown = visible?.columns[index];

    const visibleColumn =
      shown?.column === column && shown.rules?.override !== undefined
        ? shown
        : undefined;

    return [
      {
        column,
        header: visibleColumn?.header ?? null,
        reason: visibleColumn?.rules?.override?.reason ?? null,
        at: rules.override.at,
        day: dayIn(rules.override.at, reader.timeZone),
        yours: rules.override.by === reader.personId,
      },
    ];
  });
};

function rulesView(
  { rules }: ImportColumn,
  reader: Reader,
): RulesView | undefined {
  if (rules === undefined) {
    return undefined;
  }

  const { override, blankTokens, ...shown } = rules;

  return {
    ...shown,
    blankTokens: blankTokens?.filter(
      (token) => withoutIdentifier(token) !== null,
    ),
    override: override && reasonView(override, reader),
  };
}

export function mappingView(
  { columns, ...mapping }: ImportMapping,
  fileId: string | undefined,
  fields: readonly Pick<PeopleField, "key" | "kind">[],
  reader: Reader,
  locked: readonly Pick<PeopleField, "key">[],
  hidden: ReadonlySet<number>,
): MappingView {
  const kinds = new Map(fields.map(({ key, kind }) => [key, readAs(kind)]));
  const restrictions = restrictionKeys(fields);
  const unavailable = new Set(locked.map(({ key }) => key));

  return {
    ...mapping,
    fileId,
    columns: columns.map((stored) => {
      const restriction = restrictionFor(stored, restrictions);

      if (hidden.has(stored.column)) {
        return {
          column: stored.column,
          header: columnName(stored.column),
          empty: false,
          restriction: null,
          proposed: null,
          field: null,
          examples: [],
        };
      }

      const {
        found: _,
        rules: __,
        restrictionField: ___,
        refused,
        ...column
      } = stored;

      const found = findingsOf(stored);

      const doubt =
        refused === undefined ? (found.doubt ?? undefined) : undefined;

      const proposed =
        column.proposed !== null &&
        !unavailable.has(column.proposed) &&
        (restriction === undefined || restriction === column.proposed)
          ? column.proposed
          : null;

      const matched = column.field ?? proposed;
      const isDate = matched !== null && kinds.get(matched) === "date";
      const dates = datesView(found);

      return {
        ...column,
        restriction,
        proposed,
        proposedAs:
          proposed === null ? undefined : (column.proposedAs ?? "same_name"),
        refused: refused && refusedColumn(refused),
        doubt: doubt && doubtfulColumn(doubt),
        dates: isDate || dates.readable > 0 ? dates : undefined,
        rules: rulesView(stored, reader),
      };
    }),
  };
}

export const protectedIn = (
  { columns }: ImportMapping,
  hidden: boolean,
): readonly ProtectedColumn[] =>
  columns.flatMap((stored) => {
    const { column, header, refused, rules } = stored;

    if (
      refused === undefined &&
      doubtOf(findingsOf(stored), rules) === undefined
    ) {
      return [];
    }

    const shown = hidden ? "" : header.trim();

    return [
      {
        name: shown || columnName(column),
        because: refused?.because ?? "name",
      },
    ];
  });

function idProblems({ ids }: ColumnFindings): readonly Advice[] {
  const { scientific, decimal, lostZeros } = ids;

  return [
    ...(scientific === null
      ? []
      : [
          {
            happened: shortenedIds(scientific),
            nextStep: REPAIR_WORDS.scientific,
          },
        ]),
    ...(decimal === null
      ? []
      : [{ happened: decimalIds(decimal), nextStep: REPAIR_WORDS.decimal }]),
    ...(lostZeros === null
      ? []
      : [
          {
            happened: idsWithoutZeros(lostZeros),
            nextStep: REPAIR_WORDS.lostZeros,
          },
        ]),
  ];
}

export function idReport(
  { columns, confirmed }: ImportMapping,
  fields: readonly Pick<PeopleField, "key" | "kind">[],
): readonly IdReportView[] {
  const kinds = new Map(fields.map(({ key, kind }) => [key, readAs(kind)]));

  return columns.flatMap((stored) => {
    const { column, header, field, proposed, reason } = stored;
    const isDecided = confirmed || field !== null || reason !== undefined;
    const matched = isDecided ? field : proposed;

    const kind = matched === null ? undefined : kinds.get(matched);

    const holdsIds =
      kind === "source_id" ||
      (!isDecided && matched === null && namesIdColumn(header));

    const postal = kind === "postal_code";
    const found = findingsOf(stored);
    const { padded } = found.ids;

    const problems = [
      ...(holdsIds ? idProblems(found) : []),
      ...(padded && (holdsIds || postal)
        ? [paddedNumbers(padded, postal)]
        : []),
    ];

    return problems.length === 0 ? [] : [{ column, header, problems }];
  });
}
