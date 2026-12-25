import { resolveProfile } from "./profile";
import { IMPORT_TEXT_PARSER_VERSION } from "./reader";
import { planRow, planStagedRow } from "./row";
import type { MappedColumn } from "./row";
import type {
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
  return {
    sourceDigest,
    encoding,
    separator,
    headerRow,
    target: resolveProfile(target),
    mapping: {
      version: mapping.version,
      columns: mapping.columns
        .map(({ column, field }) => ({ column, field }))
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

  for (const { column, field: key } of mapping.columns) {
    if (!undecided.delete(column)) {
      return null;
    }

    if (key !== null) {
      const field = fields.get(key);

      if (field === undefined) {
        return null;
      }

      mapped.set(column, { field, longest: longest.get(column) ?? 0 });
    }
  }

  return [...undecided.values()].every(({ empty }) => empty) ? mapped : null;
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
  mapped: ReadonlyMap<number, MappedColumn>,
  required: readonly string[],
): AsyncGenerator<ImportTextResult<readonly ImportPlanRow[]>, void> {
  for await (const group of read()) {
    if (!group.ok) {
      yield group;

      return;
    }

    if (group.value.kind === "rows") {
      yield {
        ok: true,
        value: group.value.rows.map((row) =>
          planStagedRow(row, first.columns.length, mapped, required),
        ),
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
  let text: ImportTextSummary | undefined;

  for await (const group of read()) {
    if (!group.ok) {
      return group;
    }

    if (group.value.kind === "rows") {
      addLongest(longest, group.value.rows);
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

  const found = new Set(
    [...(mapped?.values() ?? [])].map(({ field }) => field.key),
  );

  if (mapped === null || !required.every((key) => found.has(key))) {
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
      rows: () => stagedRows(read, summary, mapped, required),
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
