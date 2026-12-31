import { holdsIdentifier, isScientific } from "../cells";
import type { CellReading } from "../cells";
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
  readonly isBlank: (cell: string) => boolean;
  readonly readOption?: (cell: string) => string | null | undefined;
  readonly readCell?: (cell: string, padded?: boolean) => CellReading;
}

export interface StagedColumns {
  readonly includeFileCells?: boolean;
  readonly width: number;
  readonly mapped: ReadonlyMap<number, MappedColumn>;
  readonly protectedColumns: ReadonlySet<number>;
  readonly mayBeProtected: (cell: string) => boolean;
  readonly required: readonly string[];
}

const DIGIT_KINDS = new Set(["phone", "postal_code"]);

export function toWidth(row: ImportTextRow, width: number): ImportTextRow {
  const { cells } = row;

  if (cells.length === width) {
    return row;
  }

  const added = Array.from<string>({ length: width - cells.length });
  let { length } = cells;

  while (length > width && isBlank(cells[length - 1] ?? "")) {
    length -= 1;
  }

  return { ...row, cells: [...cells.slice(0, length), ...added.fill("")] };
}

const NUMBER_KINDS = new Set([...DIGIT_KINDS, "source_id"]);

const WORD_KINDS = new Set(["email", "text", "yes_no", "option"]);

const PHONE_BREAK = /[^\p{Nd}\s().+\-\u2010-\u2015]+|[\r\n]+|(?=\+)/u;

const PHONE_DIGITS = { shortest: 7, longest: 19 };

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

  if (isScientific(typed)) {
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

const differ = (readings: readonly (string | undefined)[]) =>
  new Set(readings.filter((reading) => reading !== undefined)).size > 1;

function conflicts(effects: readonly ImportPlanEffect[]): ImportPlanProblem[] {
  return differ(effects.map(({ value }) => value)) ||
    differ(effects.map(({ date }) => date)) ||
    differ(effects.map(({ country }) => country))
    ? effects.map(({ field, column, value }) => ({
        code: "conflicting_value",
        field,
        column,
        value,
      }))
    : [];
}

function missing(
  { cells, errorColumns }: ImportTextRow,
  mapped: ReadonlyMap<number, MappedColumn>,
  required: readonly string[],
): ImportPlanProblem[] {
  const errors = new Set(errorColumns);

  return required.flatMap((key) => {
    const found = [...mapped].filter(([, { field }]) => field.key === key);
    const columns = found.map(([column]) => column);

    return found.every(([column, target]) => {
      const cell = cells[column - 1] ?? "";

      return (
        !errors.has(column) &&
        (target.isBlank(cell) || target.readOption?.(cell) === null)
      );
    })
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

function shownCells(
  { cells, malformedColumns, errorColumns }: ImportTextRow,
  { width, mapped, protectedColumns, mayBeProtected }: StagedColumns,
): ImportPlanCell[] {
  const isProtected = protectedColumns.size > 0;
  const errors = new Set(errorColumns);

  if (malformedColumns.length > 0 && isProtected) {
    return [];
  }

  return cells.flatMap((value, index) => {
    const column = index + 1;
    const target = mapped.get(column);

    return (!(errors.has(column) && value !== "") &&
      (target?.isBlank ?? isBlank)(value)) ||
      protectedColumns.has(column) ||
      (isProtected &&
        !NUMBER_KINDS.has(target?.field.kind ?? "") &&
        mayBeProtected(value)) ||
      (column > width && holdsIdentifier(value) !== undefined)
      ? []
      : [{ field: target?.field.key ?? null, column, value }];
  });
}

function movedRow(
  { cells }: ImportTextRow,
  { width, mapped, protectedColumns, mayBeProtected }: StagedColumns,
): ImportPlanProblem | undefined {
  if (protectedColumns.size === 0) {
    return undefined;
  }

  if (cells.length !== width) {
    return {
      code: "shifted_row",
      column: Math.min(...protectedColumns),
      field: null,
      value: "",
      cells: { found: cells.length, named: width },
    };
  }

  const landed = [...mapped].find(([column, { field, isBlank: isEmpty }]) => {
    const cell = cells[column - 1] ?? "";

    return WORD_KINDS.has(field.kind) && !isEmpty(cell) && mayBeProtected(cell);
  });

  return (
    landed && {
      code: "number_for_word",
      column: landed[0],
      field: landed[1].field.key,
      value: "",
    }
  );
}

const heldFor = (
  { ordinal }: ImportTextRow,
  problem: ImportPlanProblem,
  cells: readonly ImportPlanCell[],
): ImportPlanRow => ({
  ordinal,
  disposition: "needs_correction",
  effects: [],
  problems: [problem],
  warnings: [],
  cells,
});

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
  const partialDates = new Set(row.partialDates);
  const errorColumns = new Set(row.errorColumns);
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

    if (errorColumns.has(column)) {
      if (column > width) {
        problems.push({ code: "extra_cell", column, field: null, value });
      }

      if (target !== undefined) {
        problems.push({
          code: "spreadsheet_error",
          field: target.field.key,
          column,
          value,
        });
      }

      continue;
    }

    if ((target?.isBlank ?? isBlank)(value)) {
      continue;
    }

    if (column > width) {
      problems.push({ code: "extra_cell", column, field: null, value });
    }

    if (target === undefined) {
      continue;
    }

    const { key, cardinality, kind } = target.field;
    const named = { field: key, column, value };

    const chosen = kind === "option" ? target.readOption?.(value) : value;

    if (chosen === undefined) {
      problems.push({ code: "unknown_option", ...named });
      continue;
    }

    if (chosen === null) {
      continue;
    }

    const padded = row.paddedColumns?.includes(column);

    const { problem, ...reading } =
      kind === "date" && partialDates.has(column)
        ? { problem: "partial_date" as const }
        : (target.readCell?.(value, padded) ?? {});

    const effect = { ...named, value: chosen, ...reading };

    const warning =
      kind === "postal_code" && padded
        ? "shorter_than_column"
        : warningCode(value, target);

    if (problem !== undefined) {
      problems.push({ code: problem, ...named });
    } else if (warning !== null) {
      warnings.push({ code: warning, ...named });
    }

    if (holdsSeveral(kind, value)) {
      problems.push({ code: "merged_cell", ...named });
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
  columns: StagedColumns,
): ImportPlanRow {
  const { width, mapped, required } = columns;
  const moved = movedRow(row, columns);

  if (moved !== undefined) {
    return heldFor(row, moved, []);
  }

  const planned = planRow(row, width, mapped, required);
  const cells = shownCells(row, columns);
  const total = totals(cells);

  if (total !== undefined) {
    return heldFor(row, total, cells);
  }

  if (planned.disposition === "proposed") {
    return columns.includeFileCells
      ? { ...planned, file_cells: cells }
      : planned;
  }

  const shown = new Set(cells.map(({ column }) => column));

  return {
    ...planned,
    problems: planned.problems.map((problem) => {
      if (shown.has(problem.column)) {
        return problem;
      }

      const value = row.cells[problem.column - 1] ?? "";

      const blank =
        problem.code === "missing_value" &&
        !columns.protectedColumns.has(problem.column) &&
        row.malformedColumns.length === 0 &&
        holdsIdentifier(value) === undefined;

      return { ...problem, value: blank ? value : "" };
    }),
    warnings: planned.warnings.filter(({ column }) => shown.has(column)),
    cells,
  };
}
