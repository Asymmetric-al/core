import {
  columnWait,
  createBlankTest,
  createCellReading,
  createColumnReader,
  isWithheld,
  rulesInUse,
} from "../cells";
import type { ColumnFindings, ColumnRules } from "../cells";
import { resolveProfile } from "./profile";
import { IMPORT_TEXT_PARSER_VERSION } from "./reader";
import { planRow, planStagedRow } from "./row";
import type { MappedColumn, StagedColumns } from "./row";
import type {
  ImportColumnDecision,
  ImportPlan,
  ImportPlanInParts,
  ImportPlanInputs,
  ImportPlanMapping,
  ImportPlanReview,
  ImportPlanRow,
  ImportStagedPlan,
  ImportStagedPlanReview,
  ImportText,
  ImportTextGroup,
  ImportTextResult,
  ImportTextRow,
  ImportTextSummary,
} from "./types";

const NO_FINDINGS = createColumnReader().found();

type ReadGroups = () => AsyncIterable<ImportTextResult<ImportTextGroup>>;

function planInputs({
  sourceDigest,
  encoding,
  separator,
  headerRow,
  target,
  mapping,
  excludedRows,
  revisions,
}: ImportPlanInputs): ImportPlanInputs {
  const kinds = new Map(target.fields.map(({ key, kind }) => [key, kind]));

  const decided = ({
    column,
    field,
    rules,
  }: ImportColumnDecision): ImportColumnDecision => {
    const used = rulesInUse(
      field === null ? undefined : kinds.get(field),
      rules,
    );

    return used === undefined
      ? { column, field }
      : { column, field, rules: used };
  };

  return {
    sourceDigest,
    encoding,
    separator,
    headerRow,
    target: resolveProfile(target),
    mapping: {
      version: mapping.version,
      columns: mapping.columns
        .map(decided)
        .sort((left, right) => left.column - right.column),
    },
    excludedRows: [...new Set(excludedRows)].sort(
      (left, right) => left - right,
    ),
    revisions: { catalog: revisions.catalog, policy: revisions.policy },
  };
}

function addLongest(
  longest: Map<number, number>,
  rows: readonly ImportTextRow[],
): void {
  for (const { cells } of rows) {
    for (const [index, cell] of cells.entries()) {
      const { length } = cell.trim();

      if (length > (longest.get(index + 1) ?? 0)) {
        longest.set(index + 1, length);
      }
    }
  }
}

function mapColumns(
  { target, columns }: Pick<ImportText, "target" | "columns">,
  mapping: ImportPlanMapping,
  longest: ReadonlyMap<number, number>,
): Map<number, MappedColumn> | null {
  const fields = new Map(target.fields.map((field) => [field.key, field]));
  const mapped = new Map<number, MappedColumn>();
  const undecided = new Map(columns.map((column) => [column.ordinal, column]));

  for (const { column, field: key, rules } of mapping.columns) {
    if (!undecided.delete(column)) {
      return null;
    }

    if (key !== null) {
      const field = fields.get(key);

      if (field === undefined) {
        return null;
      }

      mapped.set(column, {
        field,
        longest: longest.get(column) ?? 0,
        isBlank: createBlankTest(rules?.blankTokens),
      });
    }
  }

  return [...undecided.values()].every(({ empty }) => empty) ? mapped : null;
}

function columnFindings({ columns }: ImportPlanMapping) {
  const decided = new Map(columns.map((known) => [known.column, known]));
  const readers = new Map<number, ReturnType<typeof createColumnReader>>();

  const readerOf = (column: number) => {
    const known = readers.get(column);

    if (known !== undefined) {
      return known;
    }

    const { field = null, rules } = decided.get(column) ?? {};

    const reader = createColumnReader({
      kind: field === null ? "text" : undefined,
      rules,
    });

    readers.set(column, reader);

    return reader;
  };

  return {
    add(rows: readonly ImportTextRow[]): void {
      for (const { ordinal, cells } of rows) {
        for (const [index, cell] of cells.entries()) {
          readerOf(index + 1).add(cell, ordinal);
        }
      }
    },
    found: (column: number): ColumnFindings =>
      readers.get(column)?.found() ?? NO_FINDINGS,
  };
}

function stagedColumns(
  { columns }: Pick<ImportText, "columns">,
  { columns: decisions }: ImportPlanMapping,
  mapped: ReadonlyMap<number, MappedColumn>,
  foundIn: (column: number) => ColumnFindings,
): Pick<StagedColumns, "mapped" | "withheld"> | null {
  const staged = new Map<number, MappedColumn>();
  const withheld = new Set<number>();

  const rulesOf = new Map<number, ColumnRules | undefined>(
    decisions.map(({ column, rules }) => [column, rules]),
  );

  for (const { ordinal, header } of columns) {
    const rules = rulesOf.get(ordinal);
    const target = mapped.get(ordinal);
    const found = foundIn(ordinal);

    if (isWithheld(header, found, rules)) {
      withheld.add(ordinal);
    }

    if (target !== undefined) {
      const { kind } = target.field;

      if (columnWait({ header, kind, found, rules }) !== undefined) {
        return null;
      }

      staged.set(ordinal, {
        ...target,
        readCell: createCellReading(kind, rules ?? {}, found),
      });
    }
  }

  return { mapped: staged, withheld };
}

const inOrder = (fields: readonly string[]) => [...new Set(fields)].sort();

function deepFreeze<Value>(value: Value): Value {
  if (value instanceof Object) {
    for (const entry of Object.values(value)) {
      deepFreeze(entry);
    }

    Object.freeze(value);
  }

  return value;
}

export function buildPlan(
  text: ImportText,
  review: ImportPlanReview,
): ImportTextResult<ImportPlan> {
  const inputs = planInputs({ ...review, ...text });
  const longest = new Map<number, number>();

  addLongest(longest, text.rows);

  const mapped = mapColumns(text, inputs.mapping, longest);

  if (mapped === null) {
    return { ok: false, code: "columns_unresolved" };
  }

  const excluded = new Set(inputs.excludedRows);
  const selected = text.rows.filter(({ ordinal }) => !excluded.has(ordinal));

  if (selected.length + excluded.size !== text.rows.length) {
    return { ok: false, code: "review_stale" };
  }

  return {
    ok: true,
    value: deepFreeze({
      schemaVersion: 1,
      parserVersion: text.parserVersion,
      sourceRef: text.sourceRef,
      ...inputs,
      rows: selected.map((row) => planRow(row, text.columns.length, mapped)),
    }),
  };
}

async function* stagedRows(
  read: ReadGroups,
  first: ImportTextSummary,
  columns: StagedColumns,
): AsyncGenerator<ImportTextResult<readonly ImportPlanRow[]>, void> {
  for await (const group of read()) {
    if (!group.ok) {
      yield group;

      return;
    }

    if (group.value.kind === "rows") {
      yield {
        ok: true,
        value: group.value.rows.map((row) => planStagedRow(row, columns)),
      };
    } else if (JSON.stringify(group.value.text) !== JSON.stringify(first)) {
      yield { ok: false, code: "review_stale" };
    }
  }
}

export async function planInParts(
  read: ReadGroups,
  { mapping, requiredFields, revisions }: ImportStagedPlanReview,
): Promise<ImportTextResult<ImportPlanInParts>> {
  const longest = new Map<number, number>();
  const findings = columnFindings(mapping);
  let text: ImportTextSummary | undefined;

  for await (const group of read()) {
    if (!group.ok) {
      return group;
    }

    if (group.value.kind === "rows") {
      addLongest(longest, group.value.rows);
      findings.add(group.value.rows);
    } else {
      ({ text } = group.value);
    }
  }

  if (text === undefined) {
    return { ok: false, code: "columns_unresolved" };
  }

  const summary = text;
  const required = inOrder(requiredFields);

  const inputs = planInputs({
    ...summary,
    mapping,
    revisions,
    excludedRows: [],
  });

  const mapped = mapColumns(summary, inputs.mapping, longest);

  const staged =
    mapped === null
      ? null
      : stagedColumns(summary, inputs.mapping, mapped, findings.found);

  const found = new Set(
    [...(staged?.mapped.values() ?? [])].map(({ field }) => field.key),
  );

  if (staged === null || !required.every((key) => found.has(key))) {
    return { ok: false, code: "columns_unresolved" };
  }

  return {
    ok: true,
    value: {
      plan: deepFreeze({
        schemaVersion: 2,
        parserVersion: summary.parserVersion,
        sourceRef: summary.sourceRef,
        ...inputs,
        requiredFields: required,
        rowCount: summary.rowCount,
      }),
      rows: () =>
        stagedRows(read, summary, {
          ...staged,
          width: summary.columns.length,
          required,
        }),
    },
  };
}

const currentInputs = ({
  requiredFields,
  ...inputs
}: ImportPlanInputs & {
  readonly requiredFields?: readonly string[] | undefined;
}) =>
  JSON.stringify([
    planInputs(inputs),
    requiredFields === undefined ? null : inOrder(requiredFields),
  ]);

export function assertPlanCurrent<Plan extends ImportPlan | ImportStagedPlan>(
  plan: Plan,
  current: ImportPlanInputs & {
    readonly requiredFields?: readonly string[] | undefined;
  },
): ImportTextResult<Plan> {
  const known: number = "requiredFields" in plan ? 2 : 1;

  const same =
    plan.schemaVersion === known &&
    plan.parserVersion === IMPORT_TEXT_PARSER_VERSION &&
    currentInputs(plan) === currentInputs(current);

  return same ? { ok: true, value: plan } : { ok: false, code: "review_stale" };
}
