import {
  dateInWords,
  dateProposal,
  namesIdColumn,
  offeredBlankTokens,
  refusedHeader,
} from "@asym/lib/import/cells";
import type { ColumnFindings, DateFormat } from "@asym/lib/import/cells";

import { findingsOf } from "./column-rules";
import type { PeopleField } from "./import-owners";
import type { ImportColumn, ImportMapping } from "./import-records";
import {
  DATE_FORMAT_WORDS,
  doubtfulColumn,
  idsWithoutZeros,
  refusedColumn,
  REPAIR_WORDS,
  shortenedIds,
} from "./import-words";
import type { Advice } from "./import-words";

export interface DatesView {
  readonly proposed: DateFormat | null;
  readonly choices: readonly {
    readonly format: DateFormat;
    readonly label: string;
    readonly cell: string | null;
    readonly reads: string | null;
  }[];
}

export interface RulesView {
  readonly dateFormat?: DateFormat | undefined;
  readonly country?: string | undefined;
  readonly blankTokens?: readonly string[] | undefined;
  readonly override?:
    | {
        readonly reason: string | null;
        readonly at: string;
        readonly yours: boolean;
      }
    | undefined;
}

export interface ColumnView extends Omit<ImportColumn, "found" | "rules"> {
  readonly kind?: string | undefined;
  readonly refused?: Advice | undefined;
  readonly doubt?: Advice | undefined;
  readonly dates?: DatesView | undefined;
  readonly blankTokens?: readonly string[] | undefined;
  readonly rules?: RulesView | undefined;
}

export interface MappingView extends Omit<ImportMapping, "columns"> {
  readonly columns: readonly ColumnView[];
}

export interface IdReportView {
  readonly column: number;
  readonly header: string | null;
  readonly problems: readonly Advice[];
}

function datesView({ dates }: ColumnFindings): DatesView {
  const { proposed, choices } = dateProposal(dates);

  return {
    proposed: proposed ?? null,
    choices: choices.map(({ format, cell, reads }) => ({
      format,
      label: DATE_FORMAT_WORDS[format],
      cell,
      reads: reads === null ? null : dateInWords(reads),
    })),
  };
}

function rulesView(
  { rules }: ImportColumn,
  viewer: string,
): RulesView | undefined {
  if (rules === undefined) {
    return undefined;
  }

  const { override, ...shown } = rules;

  return {
    ...shown,
    override: override && {
      reason: override.reason,
      at: override.at,
      yours: override.by === viewer,
    },
  };
}

export function mappingView(
  { columns, ...mapping }: ImportMapping,
  fields: readonly Pick<PeopleField, "key" | "kind">[],
  viewer: string,
): MappingView {
  const kinds = new Map(fields.map(({ key, kind }) => [key, kind]));

  return {
    ...mapping,
    columns: columns.map((stored) => {
      const { found: _, rules: __, ...column } = stored;
      const found = findingsOf(stored);
      const refused = refusedHeader(column.header);

      const kind =
        column.proposed === null ? undefined : kinds.get(column.proposed);

      return {
        ...column,
        kind,
        refused: refused && refusedColumn(refused),
        doubt:
          refused === undefined && found.doubt !== null
            ? doubtfulColumn(found.doubt)
            : undefined,
        dates: kind === "date" ? datesView(found) : undefined,
        blankTokens: kind === undefined ? undefined : offeredBlankTokens(kind),
        rules: rulesView(stored, viewer),
      };
    }),
  };
}

function idProblems({ ids }: ColumnFindings): readonly Advice[] {
  const { scientific, lostZeros } = ids;

  return [
    ...(scientific === null
      ? []
      : [
          {
            happened: shortenedIds(scientific),
            nextStep: REPAIR_WORDS.scientific,
          },
        ]),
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
  const idFields = new Set(
    fields.flatMap(({ key, kind }) => (kind === "source_id" ? [key] : [])),
  );

  return columns.flatMap((stored) => {
    const { column, header, field, proposed } = stored;
    const matched = confirmed ? field : proposed;

    const holdsIds =
      (matched !== null && idFields.has(matched)) ||
      (!confirmed && matched === null && namesIdColumn(header));

    const problems = holdsIds ? idProblems(findingsOf(stored)) : [];

    return problems.length === 0 ? [] : [{ column, header, problems }];
  });
}
