import {
  dateInWords,
  dateProposal,
  doubtOf,
  holdsIdentifier,
  namesIdColumn,
  offeredBlankTokens,
} from "@asym/lib/import/cells";
import type {
  ColumnFindings,
  ColumnOverride,
  DateFormat,
} from "@asym/lib/import/cells";

import { findingsOf } from "./column-rules";
import { readAs } from "./column-use";
import type { PeopleField } from "./import-owners";
import type { ImportColumn, ImportMapping } from "./import-records";
import {
  columnName,
  DATE_FORMAT_WORDS,
  decimalIds,
  doubtfulColumn,
  idsWithoutZeros,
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
  readonly yours: boolean;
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
  "found" | "refused" | "rules"
> {
  readonly kind?: string | undefined;
  readonly refused?: Advice | undefined;
  readonly doubt?: Advice | undefined;
  readonly dates?: DatesView | undefined;
  readonly blankTokens?: readonly string[] | undefined;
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
  viewer: string,
): ReasonView => ({
  reason: withoutIdentifier(reason),
  at,
  yours: by === viewer,
});

export const overridesView = (
  { columns, confirmed }: ImportMapping,
  viewer: string,
  seesFile: boolean,
): readonly OverrideView[] =>
  columns.flatMap(({ column, header, field, rules }) => {
    if (!confirmed || field === null || rules?.override === undefined) {
      return [];
    }

    const { reason, ...given } = reasonView(rules.override, viewer);

    return [
      {
        column,
        header: seesFile ? header : null,
        reason: seesFile ? reason : null,
        ...given,
      },
    ];
  });

function rulesView(
  { rules }: ImportColumn,
  viewer: string,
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
    override: override && reasonView(override, viewer),
  };
}

export function mappingView(
  { columns, ...mapping }: ImportMapping,
  fileId: string | undefined,
  fields: readonly Pick<PeopleField, "key" | "kind">[],
  viewer: string,
): MappingView {
  const kinds = new Map(fields.map(({ key, kind }) => [key, readAs(kind)]));

  return {
    ...mapping,
    fileId,
    columns: columns.map((stored) => {
      const { found: _, rules: __, refused, ...column } = stored;
      const found = findingsOf(stored);

      const doubt =
        refused === undefined ? (found.doubt ?? undefined) : undefined;

      const kind =
        column.proposed === null ? undefined : kinds.get(column.proposed);

      return {
        ...column,
        kind,
        refused: refused && refusedColumn(refused),
        doubt: doubt && doubtfulColumn(doubt),
        dates: kind === "date" ? datesView(found) : undefined,
        blankTokens: kind === undefined ? undefined : offeredBlankTokens(kind),
        rules: rulesView(stored, viewer),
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
    const { column, header, field, proposed } = stored;
    const matched = confirmed ? field : proposed;

    const kind = matched === null ? undefined : kinds.get(matched);

    const holdsIds =
      kind === "source_id" ||
      (!confirmed && matched === null && namesIdColumn(header));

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
