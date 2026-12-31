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

import { rememberedColumns } from "./remembered-columns";
import type { ColumnMode } from "./column-labels";
import { alwaysUsed, findsPeople, modeOf, whyNotReplace } from "./column-modes";
import { findingsOf } from "./column-rules";
import {
  hiddenColumns,
  readAs,
  restrictionFor,
  restrictionKeys,
} from "./column-use";
import type { PeopleField } from "./import-owners";
import type {
  FoundImport,
  ImportColumn,
  ImportMapping,
  ImportRecord,
  RememberedVersion,
} from "./import-records";
import {
  columnName,
  DATE_FORMAT_WORDS,
  dayIn,
  decimalIds,
  doubtfulColumn,
  idsWithoutZeros,
  LEFT_OUT_WORDS,
  MODE_NOTES,
  paddedNumbers,
  refusedColumn,
  REPAIR_WORDS,
  REPLACE_WORDS,
  shortenedIds,
  valuesToChange,
  valuesWillChange,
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
  "found" | "mode" | "refused" | "rules" | "restrictionField"
> {
  readonly restriction?: string | null | undefined;
  readonly refused?: Advice | undefined;
  readonly doubt?: Advice | undefined;
  readonly dates?: DatesView | undefined;
  readonly rules?: RulesView | undefined;
}

export interface MappingView extends Omit<
  ImportMapping,
  "columns" | "remembered"
> {
  readonly offer?: RememberedVersion | undefined;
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

export type ReplaceRight = "held" | "not_held" | "unreadable";

export interface ModesViewer {
  readonly seesFile: boolean;
  readonly isOpen: boolean;
  readonly isChecked: boolean;
  readonly replaces: Readonly<Record<string, number>> | undefined;
  readonly mayReplace: ReplaceRight | undefined;
}

export interface ColumnModeView {
  readonly column: number;
  readonly header: string | null;
  readonly label: string;
  readonly mode: ColumnMode;
  readonly modes: readonly ColumnMode[];
  readonly mayChoose: boolean;
  readonly changes: string | null;
  readonly note: string | null;
}

export function columnModesView(
  { columns, confirmed }: Pick<ImportMapping, "columns" | "confirmed">,
  fields: readonly PeopleField[],
  locked: readonly Pick<PeopleField, "key">[],
  { seesFile, isOpen, isChecked, replaces, mayReplace }: ModesViewer,
): readonly ColumnModeView[] {
  const closed = new Set(locked.map(({ key }) => key));
  const hidden = hiddenColumns(columns, fields, closed);

  return columns.flatMap((stored) => {
    const { column, header, field: key } = stored;
    const field = fields.find((each) => each.key === key);

    if (!confirmed || field === undefined || hidden.has(column)) {
      return [];
    }

    const always = alwaysUsed(stored, fields);
    const mode = modeOf(stored, columns, fields);
    const notReplaced = whyNotReplace(stored, columns, fields);
    const isEditable = isOpen && !closed.has(field.key);
    const isOffered = isEditable && seesFile && always !== "restriction";

    const offered: ColumnMode[] = [
      "fill_empty",
      ...(mayReplace === "held" && notReplaced === undefined
        ? (["replace"] as const)
        : []),
      ...(always === undefined ? (["ignore"] as const) : []),
    ];

    const modes = isOffered ? offered : [];

    const noteOf = (): keyof typeof MODE_NOTES | undefined => {
      if (mode === "replace" && mayReplace === "not_held") {
        return modes.length > 0 ? "replace_not_yours" : "replace_set";
      }

      if (mode === "replace" && mayReplace === "unreadable") {
        return "replace_unchecked";
      }

      if (always !== undefined) {
        return always;
      }

      if (mode === "ignore" && findsPeople(stored, fields)) {
        return "still_finds";
      }

      if (!isOffered || notReplaced === "not_replaceable") {
        return undefined;
      }

      if (mayReplace === "unreadable") {
        return "replace_unchecked";
      }

      return mayReplace === "held" &&
        notReplaced === "another_column" &&
        mode !== "ignore"
        ? "another_column"
        : undefined;
    };

    const count = isChecked ? replaces?.[field.key] : undefined;

    const promised =
      count === undefined ? REPLACE_WORDS.nextCheck : valuesWillChange(count);

    const note = noteOf();

    return [
      {
        column,
        header: seesFile ? header : null,
        label: field.label,
        mode,
        modes,
        mayChoose: modes.some((each) => each !== mode),
        changes: mode === "replace" && isEditable ? promised : null,
        note: note === undefined ? null : MODE_NOTES[note],
      },
    ];
  });
}

export interface ValuesChanged {
  readonly column: number;
  readonly label: string;
  readonly before: number;
  readonly now: number;
}

export function valuesChangedView(
  views: readonly ColumnModeView[],
  columns: ImportMapping["columns"],
  last: ModesViewer["replaces"],
  { isChecked, replaces }: Pick<ModesViewer, "isChecked" | "replaces">,
): readonly ValuesChanged[] | undefined {
  const changed = views.flatMap(({ column, label, changes }) => {
    const key = columns.find((each) => each.column === column)?.field ?? "";
    const before = last?.[key];
    const now = replaces?.[key];

    return changes === null ||
      before === undefined ||
      now === undefined ||
      before === now
      ? []
      : [{ column, label: valuesToChange(label), before, now }];
  });

  return isChecked && changed.length > 0 ? changed : undefined;
}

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
  source: ImportMapping,
  record: ImportRecord,
  fields: readonly PeopleField[],
  reader: Reader,
  locked: readonly Pick<PeopleField, "key">[],
  hidden: ReadonlySet<number>,
): MappingView {
  const {
    columns: storedColumns,
    remembered: _remembered,
    ...mapping
  } = source;

  const remembered = rememberedColumns(record, source, fields);
  const columns = remembered?.columns ?? storedColumns;
  const kinds = new Map(fields.map(({ key, kind }) => [key, readAs(kind)]));
  const restrictions = restrictionKeys(fields);
  const unavailable = new Set(locked.map(({ key }) => key));

  return {
    ...mapping,
    fileId: record.file?.id,
    ...(remembered && { offer: remembered.offer }),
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
        mode: ____,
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
