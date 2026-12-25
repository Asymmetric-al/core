import { isBlank } from "./records";
import type {
  ImportPlanCell,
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

const PHONE_BREAK = /[^\p{Nd}\s().+\-\u2010-\u2015]+|[\r\n]+|(?=\+)/u;

const PHONE_DIGITS = { shortest: 7, longest: 19 };

const SCIENTIFIC_NOTATION = /^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/iu;

const TOTALS_LABEL = /^(?:grand\s+|sub[\s-]?)?totals?\s*:?$/iu;

const AMOUNT = /^[-+(]?\s*\p{Sc}?\s*[-+]?\d[\d.,'\s]*\p{Sc}?\s*\)?$/u;

const DECIMAL_WHOLE_NUMBER = /^[+-]?\d+(?:\.0+|,0{1,2})$/u;

function holdsSeveralPhones(value: string): boolean {
  const lengths = value
    .split(PHONE_BREAK)
    .map((part) => part.replaceAll(/\P{Nd}/gu, "").length);

  return (
    lengths.filter((length) => length >= PHONE_DIGITS.shortest).length > 1 ||
    lengths.some((length) => length > PHONE_DIGITS.longest)
  );
}

function holdsSeveral(kind: string, value: string): boolean {
  if (kind === "email") {
    return value.split("@").length > 2;
  }

  return kind === "phone" && holdsSeveralPhones(value);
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

function missing(
  { cells }: ImportTextRow,
  mapped: ReadonlyMap<number, MappedColumn>,
  required: readonly string[],
): ImportPlanProblem[] {
  return required.flatMap((key) => {
    const columns = [...mapped].flatMap(([column, { field }]) =>
      field.key === key ? [column] : [],
    );

    return columns.every((column) => isBlank(cells[column - 1] ?? ""))
      ? [
          {
            code: "missing_value",
            column: Math.min(...columns),
            field: key,
            value: "",
          },
        ]
      : [];
  });
}

const filledCells = (
  { cells }: ImportTextRow,
  mapped: ReadonlyMap<number, MappedColumn>,
): ImportPlanCell[] =>
  cells.flatMap((value, index) =>
    isBlank(value)
      ? []
      : [
          {
            field: mapped.get(index + 1)?.field.key ?? null,
            column: index + 1,
            value,
          },
        ],
  );

function totals([first, ...rest]: readonly ImportPlanCell[]):
  | ImportPlanProblem
  | undefined {
  return first !== undefined &&
    TOTALS_LABEL.test(first.value.trim()) &&
    rest.every(({ value }) => AMOUNT.test(value.trim()))
    ? { code: "totals_row", ...first }
    : undefined;
}

export function planRow(
  row: ImportTextRow,
  width: number,
  mapped: ReadonlyMap<number, MappedColumn>,
  required: readonly string[] = [],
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

  problems.push(
    ...[...singles.values()].flatMap(conflicts),
    ...missing(row, mapped, required),
  );

  const clean = problems.length === 0;

  return {
    ordinal: row.ordinal,
    disposition: clean ? "proposed" : "needs_correction",
    effects: clean ? effects : [],
    problems,
    warnings,
  };
}

export function planStagedRow(
  row: ImportTextRow,
  width: number,
  mapped: ReadonlyMap<number, MappedColumn>,
  required: readonly string[],
): ImportPlanRow {
  const planned = planRow(row, width, mapped, required);
  const cells = filledCells(row, mapped);
  const total = totals(cells);

  if (total !== undefined) {
    return {
      ordinal: row.ordinal,
      disposition: "needs_correction",
      effects: [],
      problems: [total],
      warnings: [],
      cells,
    };
  }

  return planned.disposition === "proposed" ? planned : { ...planned, cells };
}
