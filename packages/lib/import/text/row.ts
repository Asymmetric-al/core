import { isBlank } from "./records";
import type {
  ImportPlanEffect,
  ImportPlanProblem,
  ImportPlanRow,
  ImportPlanWarning,
  ImportTargetField,
  ImportTextRow,
} from "./types";

export interface MappedColumn {
  readonly field: ImportTargetField;
  readonly longest: number;
}

const DIGIT_KINDS = new Set(["phone", "postal_code"]);

const PHONE_BREAK = /[;,/|\r\n]/u;

const SCIENTIFIC_NOTATION = /^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/iu;

const DECIMAL_WHOLE_NUMBER = /^[+-]?\d+\.0+$/u;

function holdsSeveral(kind: string, value: string): boolean {
  if (kind === "email") {
    return value.split("@").length > 2;
  }

  return (
    kind === "phone" &&
    value
      .split(PHONE_BREAK)
      .filter((part) => part.replaceAll(/\D/gu, "").length >= 7).length > 1
  );
}

function warningCode(
  value: string,
  { field, longest }: MappedColumn,
): ImportPlanWarning["code"] | null {
  const typed = value.trim();

  if (SCIENTIFIC_NOTATION.test(typed)) {
    return "scientific_notation";
  }

  if (DECIMAL_WHOLE_NUMBER.test(typed)) {
    return "decimal_whole_number";
  }

  return DIGIT_KINDS.has(field.kind) &&
    /^\d+$/u.test(typed) &&
    typed.length < longest
    ? "shorter_than_column"
    : null;
}

function conflicts(effects: readonly ImportPlanEffect[]): ImportPlanProblem[] {
  return new Set(effects.map(({ value }) => value)).size > 1
    ? effects.map((effect) => ({ code: "conflicting_value", ...effect }))
    : [];
}

export function planRow(
  row: ImportTextRow,
  width: number,
  mapped: ReadonlyMap<number, MappedColumn>,
): ImportPlanRow {
  const malformed = new Set(row.malformedColumns);
  const problems: ImportPlanProblem[] = [];
  const warnings: ImportPlanWarning[] = [];
  const effects: ImportPlanEffect[] = [];
  const singles = new Map<string, ImportPlanEffect[]>();

  for (const [index, value] of row.cells.entries()) {
    const column = index + 1;
    const target = mapped.get(column);

    if (malformed.has(column)) {
      problems.push({ code: "malformed_quote", column, field: null, value });
    }

    if (isBlank(value)) {
      continue;
    }

    if (column > width) {
      problems.push({ code: "extra_cell", column, field: null, value });
    }

    if (target === undefined) {
      continue;
    }

    const { key, cardinality, kind } = target.field;
    const effect = { field: key, column, value };
    const warning = warningCode(value, target);

    if (warning !== null) {
      warnings.push({ code: warning, ...effect });
    }

    if (holdsSeveral(kind, value)) {
      problems.push({ code: "merged_cell", ...effect });
    }

    const earlier = singles.get(key);

    if (cardinality === "single" && earlier !== undefined) {
      earlier.push(effect);
      continue;
    }

    if (cardinality === "single") {
      singles.set(key, [effect]);
    }

    effects.push(effect);
  }

  problems.push(...[...singles.values()].flatMap(conflicts));

  const clean = problems.length === 0;

  return {
    ordinal: row.ordinal,
    disposition: clean ? "proposed" : "needs_correction",
    effects: clean ? effects : [],
    problems,
    warnings,
  };
}
