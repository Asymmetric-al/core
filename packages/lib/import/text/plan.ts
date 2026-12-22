import { resolveProfile } from "./profile";
import { IMPORT_TEXT_PARSER_VERSION } from "./reader";
import { planRow } from "./row";
import type { MappedColumn } from "./row";
import type {
  ImportPlan,
  ImportPlanInputs,
  ImportPlanMapping,
  ImportPlanReview,
  ImportText,
  ImportTextResult,
} from "./types";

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

function longestValues(rows: ImportText["rows"]): Map<number, number> {
  const longest = new Map<number, number>();

  for (const { cells } of rows) {
    for (const [index, cell] of cells.entries()) {
      const { length } = cell.trim();

      if (length > (longest.get(index + 1) ?? 0)) {
        longest.set(index + 1, length);
      }
    }
  }

  return longest;
}

function mapColumns(
  text: ImportText,
  mapping: ImportPlanMapping,
): Map<number, MappedColumn> | null {
  const fields = new Map(text.target.fields.map((field) => [field.key, field]));
  const longest = longestValues(text.rows);
  const mapped = new Map<number, MappedColumn>();

  const undecided = new Map(
    text.columns.map((column) => [column.ordinal, column]),
  );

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
  const inputs = planInputs({ ...text, ...review });
  const mapped = mapColumns(text, inputs.mapping);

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

export function assertPlanCurrent(
  plan: ImportPlan,
  current: ImportPlanInputs,
): ImportTextResult<ImportPlan> {
  const same =
    plan.schemaVersion === 1 &&
    plan.parserVersion === IMPORT_TEXT_PARSER_VERSION &&
    JSON.stringify(planInputs(plan)) === JSON.stringify(planInputs(current));

  return same ? { ok: true, value: plan } : { ok: false, code: "review_stale" };
}
