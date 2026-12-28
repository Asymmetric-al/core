import {
  columnReference,
  repeatedRestriction,
} from "@asym/api/admin/imports-migration/column-labels";
import type { ColumnLabel } from "@asym/api/admin/imports-migration/column-labels";
import {
  answerUnder,
  chooseFields,
  COLUMN_WORDS,
  columnName,
  confirmFields,
  lockedRequired,
  noColumnFor,
  sayWhyLeftOut,
  usedTwice,
} from "@asym/api/admin/imports-migration/import-words";

import { isMissingRule } from "./column-rules";
import type { RuledColumn } from "./column-rules";
import type { ColumnChoice, GivenRules } from "./import-api";
import type { ColumnDraft, Decision, Mapping } from "./kept-step";
import type { Prepared } from "./step-props";

type MappedColumn = Mapping["columns"][number];

export type OfferedField = Prepared["fields"][number];

export interface DecidedColumn {
  readonly column: MappedColumn;
  readonly name: string;
  readonly decision: Decision | undefined;
  readonly proposed: OfferedField | undefined;
  readonly field: OfferedField | undefined;
  readonly lostField: boolean;
  readonly label: ColumnLabel | undefined;
  readonly rules: GivenRules;
  readonly ruled: RuledColumn | undefined;
  readonly typed: string;
}

export const nameOf = ({ header, column }: MappedColumn): string =>
  header.trim() || columnName(column);

const isOutdated = (
  { proposed, restriction }: MappedColumn,
  decision: Decision | undefined,
  fields: readonly OfferedField[],
): boolean => {
  if (restriction !== undefined) {
    return (
      restriction === null ||
      decision?.way === "leave" ||
      decision?.field !== restriction
    );
  }

  return (
    decision?.way === "proposed" &&
    decision.field !== proposed &&
    fields.some(({ key }) => key === decision.field)
  );
};

function labelOf(
  { proposedAs }: MappedColumn,
  decision: Decision | undefined,
  hasProposal: boolean,
  hasField: boolean,
): ColumnLabel | undefined {
  if (decision?.way === "field") {
    return hasField ? "chosen" : undefined;
  }

  return hasProposal && decision?.way !== "leave" ? proposedAs : undefined;
}

export function decideColumn(
  column: MappedColumn,
  { decisions, rules, typed }: ColumnDraft,
  { fields, country }: Prepared,
): DecidedColumn {
  const kept = decisions.get(column.column);
  const decision = isOutdated(column, kept, fields) ? undefined : kept;

  const target =
    column.restriction === undefined ? column.proposed : column.restriction;

  const proposed = fields.find(({ key }) => key === target);

  const key =
    decision === undefined || decision.way === "leave" ? null : decision.field;

  const field = fields.find((each) => each.key === key);

  return {
    column,
    name: nameOf(column),
    decision,
    proposed,
    field,
    lostField: key !== null && field === undefined,
    label: labelOf(
      column,
      decision,
      proposed !== undefined,
      field !== undefined,
    ),
    rules: {
      dateFormat: column.dates?.proposed ?? undefined,
      country,
      ...rules.get(column.column),
    },
    ruled: field && {
      ...column,
      kind: field.kind,
      blankTokens: field.blankTokens,
    },
    typed: typed.get(column.column) ?? "",
  };
}

const isLeftOut = ({ decision }: DecidedColumn) => decision?.way === "leave";

const isUndecided = (decided: DecidedColumn): boolean =>
  decided.field === undefined && !isLeftOut(decided);

export const canLeaveOut = (decided: DecidedColumn): boolean =>
  decided.column.restriction === undefined && isUndecided(decided);

const lacksReason = ({ decision }: DecidedColumn) =>
  decision?.way === "leave" && decision.reason === null;

export const isRuleOpen = ({ ruled, rules, typed }: DecidedColumn): boolean =>
  ruled !== undefined && (isMissingRule(ruled, rules) || typed.trim() !== "");

export interface OpenPoint {
  readonly about:
    | "field"
    | "reason"
    | "twice"
    | "rules"
    | "address"
    | "source"
    | "file";
  readonly columns: readonly number[];
  readonly words: string;
}

function pointFor(
  about: OpenPoint["about"],
  found: readonly DecidedColumn[],
  words: (names: readonly string[]) => string,
): readonly OpenPoint[] {
  return found.length === 0
    ? []
    : [
        {
          about,
          columns: found.map(({ column }) => column.column),
          words: words(found.map(({ name }) => name)),
        },
      ];
}

export function openPoints(
  decided: readonly DecidedColumn[],
  { fields, lockedFields }: Prepared,
  asks: { readonly address: boolean; readonly source: boolean },
): readonly OpenPoint[] {
  const repeated = repeatedRestriction(
    decided,
    ({ column }) => column.restriction,
  );

  if (repeated !== undefined) {
    return pointFor("file", repeated, () => {
      const names = repeated.map(({ column, name }) =>
        columnReference(column.column, name),
      );

      return `${names.join(" and ")} ${COLUMN_WORDS.repeatedRestriction}`;
    });
  }

  const undecided = decided.filter(canLeaveOut);

  const restrictions = decided.filter(
    (each) => each.column.restriction !== undefined && isUndecided(each),
  );

  const missing = fields.flatMap(({ key, label, required }) =>
    required && !decided.some(({ field }) => field?.key === key) ? [label] : [],
  );

  return [
    ...restrictions.map(({ column, name, proposed }): OpenPoint => ({
      about: proposed === undefined ? "file" : "field",
      columns: [column.column],
      words: `${proposed === undefined ? COLUMN_WORDS.restrictionLocked : COLUMN_WORDS.confirmRestriction} ${name}.`,
    })),
    ...pointFor(
      "field",
      undecided.filter(({ proposed }) => proposed !== undefined),
      confirmFields,
    ),
    ...pointFor(
      "field",
      undecided.filter(({ proposed }) => proposed === undefined),
      chooseFields,
    ),
    ...pointFor("reason", decided.filter(lacksReason), sayWhyLeftOut),
    ...fields.flatMap(({ key, label }) => {
      const users = decided.filter(({ field }) => field?.key === key);

      return users.length < 2
        ? []
        : pointFor("twice", users, (names) => usedTwice(names, label));
    }),
    ...pointFor("rules", decided.filter(isRuleOpen), answerUnder),
    ...(asks.address
      ? [
          {
            about: "address",
            columns: [],
            words: COLUMN_WORDS.sayAddresses,
          } as const,
        ]
      : []),
    ...(asks.source
      ? [
          {
            about: "source",
            columns: [],
            words: COLUMN_WORDS.saySource,
          } as const,
        ]
      : []),
    ...(missing.length === 0
      ? []
      : [{ about: "file", columns: [], words: noColumnFor(missing) } as const]),
    ...(lockedFields.length === 0
      ? []
      : [
          {
            about: "file",
            columns: [],
            words: lockedRequired(lockedFields),
          } as const,
        ]),
  ];
}

function rulesSent({
  column,
  field,
  rules: { dateFormat, country, blankTokens, override },
}: DecidedColumn): GivenRules {
  return {
    dateFormat: field?.kind === "date" ? dateFormat : undefined,
    country: field?.kind === "phone" ? country : undefined,
    blankTokens,
    override: column.doubt === undefined ? undefined : override,
  };
}

export function choiceFor(decided: DecidedColumn): ColumnChoice {
  const { column, decision, field } = decided;

  if (field === undefined) {
    return {
      column: column.column,
      field: null,
      ...(decision?.way === "leave" &&
        decision.reason !== null && { reason: decision.reason }),
    };
  }

  return {
    column: column.column,
    field: field.key,
    rules: rulesSent(decided),
    ...(decision?.way === "field" && { chosen: true }),
  };
}
