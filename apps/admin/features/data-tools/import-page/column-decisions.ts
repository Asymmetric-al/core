import {
  columnReference,
  hasToken,
  repeatedRestrictions,
  risksRestriction,
} from "@asym/api/admin/imports-migration/column-labels";
import type { ColumnLabel } from "@asym/api/admin/imports-migration/column-labels";
import { matchesSourceLabel } from "@asym/api/admin/imports-migration/import-answers";
import {
  answerUnder,
  chooseFields,
  COLUMN_WORDS,
  columnName,
  columnSentence,
  confirmFields,
  lockedRequired,
  moreColumns,
  noColumnFor,
  sayWhyLeftOut,
  usedTwice,
} from "@asym/api/admin/imports-migration/import-words";

import { isMissingRule } from "./column-rules";
import type { RuledColumn } from "./column-rules";
import type { ColumnChoice, GivenRules, ImportSource } from "./import-api";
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

export const nameOf = ({
  header,
  column,
}: Pick<MappedColumn, "column" | "header">): string =>
  header.trim() || columnName(column);

const isOutdated = (
  { proposed, restriction }: MappedColumn,
  decision: Decision | undefined,
  fields: ReadonlyMap<string, OfferedField>,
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
    fields.has(decision.field)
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
  fields: ReadonlyMap<string, OfferedField>,
  country: Prepared["country"],
  hidden: boolean,
): DecidedColumn {
  const kept = decisions.get(column.column);
  const decision = isOutdated(column, kept, fields) ? undefined : kept;

  const target =
    column.restriction === undefined ? column.proposed : column.restriction;

  const proposed = target === null ? undefined : fields.get(target);

  const key =
    decision === undefined || decision.way === "leave" ? null : decision.field;

  const field = key === null ? undefined : fields.get(key);

  const restricted =
    column.restriction !== undefined || field?.kind === "restriction";

  const saved = rules.get(column.column);

  const blankTokens =
    hidden && restricted
      ? saved?.blankTokens?.filter((token) => !risksRestriction(token))
      : saved?.blankTokens;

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
      ...saved,
      blankTokens,
    },
    ruled: field && {
      ...column,
      kind: field.kind,
      blankTokens: field.blankTokens,
    },
    typed: hidden || restricted ? "" : (typed.get(column.column) ?? ""),
  };
}

const isLeftOut = ({ decision }: DecidedColumn) => decision?.way === "leave";

const isUndecided = (decided: DecidedColumn): boolean =>
  decided.field === undefined && !isLeftOut(decided);

export const canLeaveOut = (decided: DecidedColumn): boolean =>
  decided.column.restriction === undefined && isUndecided(decided);

const lacksReason = ({ decision }: DecidedColumn) =>
  decision?.way === "leave" && decision.reason === null;

export const isComplete = ({
  decision,
  field,
  ruled,
  rules,
}: DecidedColumn): boolean =>
  field === undefined
    ? decision?.way === "leave" && decision.reason !== null
    : ruled !== undefined && !isMissingRule(ruled, rules);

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
  readonly words: string | ReturnType<typeof columnSentence>;
}

function pointFor(
  about: OpenPoint["about"],
  found: readonly DecidedColumn[],
  words: (names: readonly string[]) => OpenPoint["words"],
): readonly OpenPoint[] {
  const names = found.slice(0, 5).map(({ name }) => name);

  if (found.length > names.length) {
    names.push(moreColumns(found.length - names.length));
  }

  return found.length === 0
    ? []
    : [
        {
          about,
          columns: found.map(({ column }) => column.column),
          words: words(names),
        },
      ];
}

export function openPoints(
  decided: readonly DecidedColumn[],
  { fields, lockedFields }: Prepared,
  asks: { readonly address: boolean; readonly source: boolean },
): readonly OpenPoint[] {
  const repeated = repeatedRestrictions(
    decided,
    ({ column }) => column.restriction,
  );

  const duplicates = new Set(repeated.flat());

  const fileChanges = repeated.flatMap((group) =>
    pointFor(
      "file",
      group.map((each) => ({
        ...each,
        name: columnReference(each.column.column, each.name),
      })),
      (names) =>
        columnSentence(names, "", ` ${COLUMN_WORDS.repeatedRestriction}`),
    ),
  );

  const undecided = decided.filter(canLeaveOut);

  const restrictions = decided.filter(
    (each) =>
      each.column.restriction !== undefined &&
      !duplicates.has(each) &&
      isUndecided(each),
  );

  const uses = new Map<string, DecidedColumn[]>();

  for (const each of decided) {
    if (each.field !== undefined) {
      const users = uses.get(each.field.key) ?? [];

      users.push(each);
      uses.set(each.field.key, users);
    }
  }

  const missing = fields.flatMap(({ key, label, required }) =>
    required && !uses.has(key) ? [label] : [],
  );

  return [
    ...fileChanges,
    ...restrictions.map(({ column, name, proposed }): OpenPoint => ({
      about: proposed === undefined ? "file" : "field",
      columns: [column.column],
      words: columnSentence(
        [name],
        `${proposed === undefined ? COLUMN_WORDS.restrictionLocked : COLUMN_WORDS.confirmRestriction} `,
      ),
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
      const users = uses.get(key) ?? [];

      return users.length < 2 || users.every((user) => duplicates.has(user))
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

function sameSource(
  sources: Prepared["sources"],
  source: ImportSource | undefined,
): boolean {
  if (source === undefined) {
    return sources === undefined || sources.chosen === null;
  }

  if ("id" in source) {
    return sources?.chosen === source.id;
  }

  const chosen = sources?.known.find(({ id }) => id === sources.chosen);

  return chosen !== undefined && matchesSourceLabel(source.name, chosen.label);
}

function sameRules(
  requested: GivenRules | undefined,
  current: MappedColumn,
  previous: MappedColumn,
  offered: readonly string[] | undefined,
): boolean {
  const saved = current.rules;
  const expected = requested?.blankTokens ?? [];
  const actual = saved?.blankTokens ?? [];

  const blanks =
    offered === undefined
      ? expected
      : expected.filter((token) => hasToken(offered, token));

  if (
    saved?.dateFormat !== requested?.dateFormat ||
    saved?.country !== requested?.country ||
    actual.length !== blanks.length ||
    !actual.every((token) => hasToken(blanks, token))
  ) {
    return false;
  }

  const override = requested?.override;

  if (override === undefined) {
    return saved?.override === undefined;
  }

  if (saved?.override === undefined) {
    return false;
  }

  return "kept" in override
    ? previous.rules?.override?.reason === saved.override.reason
    : saved.override.yours && saved.override.reason === override.reason.trim();
}

export function hasSavedChoices(
  latest: Prepared | null,
  previous: Mapping,
  choices: readonly ColumnChoice[],
  source: ImportSource | undefined,
  addressService: boolean | undefined,
  hidden: boolean,
  versions = 1,
): boolean {
  const mapping = latest?.mapping;

  if (
    !mapping?.confirmed ||
    !latest ||
    previous.version === undefined ||
    mapping.version !== previous.version + versions ||
    mapping.fileId !== previous.fileId ||
    mapping.headerRow !== previous.headerRow ||
    mapping.separator !== previous.separator ||
    mapping.columns.length !== previous.columns.length ||
    !sameSource(latest.sources, source)
  ) {
    return false;
  }

  const byColumn = new Map(choices.map((choice) => [choice.column, choice]));
  const fields = new Map(latest.fields.map((field) => [field.key, field]));

  return mapping.columns.every((saved, index) => {
    const old = previous.columns[index];
    const requested = byColumn.get(saved.column);

    if (old?.column !== saved.column || old.empty !== saved.empty) {
      return false;
    }

    if (requested === undefined) {
      return saved.empty && saved.field === null;
    }

    const field = saved.field === null ? undefined : fields.get(saved.field);

    return (
      saved.field === requested.field &&
      Boolean(saved.chosen) === Boolean(requested.chosen) &&
      saved.reason === requested.reason &&
      saved.fromAddressService ===
        (field?.address ? addressService : undefined) &&
      sameRules(
        requested.rules,
        saved,
        old,
        hidden ? field?.blankTokens : undefined,
      )
    );
  });
}
