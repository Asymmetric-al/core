import { isBlank } from "../text/records";
import type { Budget, SheetBudgets, WorkbookBounds } from "./bounds";
import { readDate } from "./dates";
import {
  changesDigits,
  hasLeadingPadding,
  PLAIN_STYLE,
  shorterText,
} from "./formats";
import {
  createAreas,
  LAST_COLUMN,
  LAST_ROW,
  readPlace,
  readRange,
} from "./references";
import type { Areas } from "./references";
import { WorkbookStopError } from "./stop";
import { MAIN_NAMESPACE } from "./tables";
import type { CellStyles, MergedCells, SharedStrings } from "./tables";
import { createTextReader, detached } from "./text";
import type { ImportWorkbookMark, ImportWorkbookRow } from "./types";
import { parseXml } from "./xml";
import type { XmlAttributes } from "./xml";
import type { ZipMember } from "./zip";

interface CellValue {
  readonly text: string;
  readonly shared: number | null;
}

interface FoundCell extends CellValue {
  readonly column: number;
  readonly formula: string | null;
  readonly missing: boolean;
  readonly padded: boolean;
  readonly marks: readonly ImportWorkbookMark[];
}

export interface FoundRow {
  readonly ordinal: number;
  readonly bytes: number;
  readonly cells: readonly FoundCell[];
}

export interface SheetTables {
  readonly strings: SharedStrings;
  readonly styles: CellStyles;
  readonly from1904: boolean;
}

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/u;
const INDEX = /^\d{1,10}$/u;
const ROW = /^[1-9]\d{0,6}$/u;

const BOOLEANS = new Map([
  ["1", "TRUE"],
  ["true", "TRUE"],
  ["0", "FALSE"],
  ["false", "FALSE"],
]);

const SPREAD_FORMULAS = new Set(["array", "dataTable"]);

const NO_MARKS: readonly ImportWorkbookMark[] = [];

const textOnly = (text: string): CellValue => ({ text, shared: null });

function damaged(): never {
  throw new WorkbookStopError("workbook_damaged");
}

const markBytes = (mark: ImportWorkbookMark): number => {
  if (mark.kind === "date") {
    return Buffer.byteLength(mark.stored);
  }

  return mark.kind === "precision" ? Buffer.byteLength(mark.short) : 0;
};

function createCellReader(
  { strings, styles, from1904 }: SheetTables,
  bounds: WorkbookBounds,
  startArea: (reference: string) => void,
) {
  const saved = createTextReader(bounds);
  const formula = createTextReader(bounds);
  const inline = createTextReader(bounds);
  const inlinePiece = { text: inline.add, close: inline.endElement };
  let type = "n";
  let style = PLAIN_STYLE;

  const startOnce = (reader: typeof saved) => () => {
    if (reader.started()) {
      damaged();
    }

    reader.start();
  };

  const plainValue = (text: string): CellValue => {
    if (text === "") {
      return textOnly(text);
    }

    if (type === "s") {
      const shared = INDEX.test(text) ? Number(text) : -1;

      return strings.bytesOf(shared) === undefined
        ? damaged()
        : { text, shared };
    }

    if (type === "b") {
      return textOnly(BOOLEANS.get(text) ?? damaged());
    }

    if (type === "n" && !NUMBER.test(text)) {
      damaged();
    }

    return textOnly(detached(text));
  };

  const readValue = (): CellValue => {
    if (type === "inlineStr") {
      return textOnly(detached((inline.started() ? inline : saved).take()));
    }

    if (inline.started()) {
      damaged();
    }

    return plainValue(saved.started() ? saved.take() : "");
  };

  const readNumber = (
    column: number,
    stored: string,
  ): Pick<FoundCell, "text" | "marks"> => {
    if (style.date === "none") {
      const short = shorterText(stored);

      if (short === null && !changesDigits(style, stored)) {
        return { text: stored, marks: NO_MARKS };
      }

      return {
        text: stored,
        marks: [
          ...(changesDigits(style, stored)
            ? [{ kind: "digits" as const, column }]
            : []),
          ...(short === null
            ? []
            : [{ kind: "precision" as const, column, short }]),
        ],
      };
    }

    const date = style.date === "clock" ? null : readDate(stored, from1904);

    return {
      text: date ?? stored,
      marks: [
        {
          kind: "date",
          column,
          stored,
          read: date !== null,
          partial: style.date !== "day",
        },
      ],
    };
  };

  return {
    open({ t = "n", s }: XmlAttributes) {
      if (!["n", "s", "str", "b", "e", "d", "inlineStr"].includes(t)) {
        damaged();
      }

      if (s !== undefined && !INDEX.test(s)) {
        damaged();
      }

      type = t;
      style = PLAIN_STYLE;

      if (styles !== null) {
        style =
          styles[Number(s ?? 0)] ?? (s === undefined ? PLAIN_STYLE : damaged());
      }

      saved.clear();
      formula.clear();
      inline.clear();
    },
    close(column: number): FoundCell {
      const { text, shared } = readValue();

      return {
        column,
        text,
        shared,
        formula: formula.started() ? detached(formula.take()) : null,
        padded: type === "n" && hasLeadingPadding(style, text),
        missing: text === "" && type !== "str",
        marks: type === "e" ? [{ kind: "error", column }] : NO_MARKS,
        ...(type === "n" && text !== "" && readNumber(column, text)),
      };
    },
    children: {
      v: { open: startOnce(saved), text: saved.add },
      f: {
        open: ({ t: kind, ref = "" }: XmlAttributes) => {
          startOnce(formula)();

          if (kind !== undefined && SPREAD_FORMULAS.has(kind)) {
            startArea(ref);
          }
        },
        text: formula.add,
      },
      is: {
        open: startOnce(inline),
        children: {
          t: inlinePiece,
          r: { children: { t: inlinePiece } },
        },
      },
    },
  };
}

function createRowReader(
  tables: SheetTables,
  bounds: WorkbookBounds,
  merged: MergedCells,
  budgets: SheetBudgets,
) {
  let rows: FoundRow[] = [];
  let ordinal = 0;
  let column = 0;
  let bytes = 0;
  let cells: FoundCell[] = [];
  let areas: Areas | null = null;
  let tableFound = false;

  const startArea = (reference: string) => {
    const range = readRange(reference);
    const { first, last } = range;

    if (
      first.row !== ordinal ||
      first.column > column ||
      last.column < column
    ) {
      damaged();
    }

    if (first.row !== last.row || first.column !== last.column) {
      budgets.formulaAreas.take(1);
    }

    areas ??= createAreas();
    areas.start(range, 0);
  };

  const cell = createCellReader(tables, bounds, startArea);

  const addBytes = (added: number) => {
    bytes += added;

    if (bytes > bounds.workbook.maxRowBytes) {
      throw new WorkbookStopError("row_exceeded");
    }
  };

  const openCell = (attributes: XmlAttributes) => {
    const { r: reference } = attributes;

    const place =
      reference === undefined
        ? { row: ordinal, column: column + 1 }
        : readPlace(reference);

    if (place.column > bounds.maxColumns) {
      throw new WorkbookStopError("columns_exceeded");
    }

    if (
      place.row !== ordinal ||
      place.column <= column ||
      place.column > LAST_COLUMN
    ) {
      damaged();
    }

    budgets.slots.take(1);

    ({ column } = place);
    cell.open(attributes);
  };

  const closeCell = () => {
    const found = cell.close(column);
    const { text, shared, formula, marks } = found;

    if (merged.covers({ row: ordinal, column })) {
      return;
    }

    addBytes(
      (shared === null
        ? Buffer.byteLength(text)
        : (tables.strings.bytesOf(shared) ?? 0)) +
        (formula === null ? 0 : Buffer.byteLength(formula) + 1),
    );

    for (const mark of marks) {
      addBytes(markBytes(mark));
    }

    cells.push(found);
  };

  const calculated = (found: FoundCell): FoundCell => {
    const inArea =
      found.formula === null &&
      areas !== null &&
      areas.nameAt({ row: ordinal, column: found.column }) !== null;

    if (!inArea) {
      return found;
    }

    addBytes(1);

    return { ...found, formula: "" };
  };

  const closeRow = () => {
    const known = areas === null ? cells : cells.map(calculated);

    const filled = known.filter(
      ({ text, formula, marks }) =>
        text !== "" || formula !== null || marks.length > 0,
    );

    if (filled.length > 0) {
      rows.push({ ordinal, bytes, cells: filled });
    }
  };

  return {
    root: {
      worksheet: {
        children: {
          sheetData: {
            open: () => {
              if (tableFound) {
                damaged();
              }

              tableFound = true;
            },
            children: {
              row: {
                open: ({ r }: XmlAttributes) => {
                  if (r !== undefined && !ROW.test(r)) {
                    damaged();
                  }

                  const next = r === undefined ? ordinal + 1 : Number(r);

                  if (next <= ordinal || next > LAST_ROW) {
                    damaged();
                  }

                  ordinal = next;
                  column = 0;
                  bytes = 0;
                  cells = [];
                },
                close: closeRow,
                children: {
                  c: {
                    open: openCell,
                    close: closeCell,
                    children: cell.children,
                  },
                },
              },
            },
          },
        },
      },
    },
    take(): readonly FoundRow[] {
      const taken = rows;

      rows = [];

      return taken;
    },
  };
}

export async function* sheetRows(
  member: ZipMember,
  tables: SheetTables,
  bounds: WorkbookBounds,
  merged: MergedCells,
  budgets: SheetBudgets,
): AsyncGenerator<readonly FoundRow[], void> {
  const reader = createRowReader(tables, bounds, merged, budgets);

  for await (const _block of parseXml(
    member,
    { namespace: MAIN_NAMESPACE, root: reader.root },
    bounds,
  )) {
    yield reader.take();
  }
}

function shownMarks(
  { column, formula, missing, marks }: FoundCell,
  value: string,
): readonly ImportWorkbookMark[] {
  if (formula === null) {
    return marks;
  }

  const failed = marks.some(({ kind }) => kind === "error") ? "error" : "value";

  return [
    {
      kind: "formula",
      column,
      saved: missing ? "missing" : failed,
      value,
    },
    ...marks.filter(({ kind }) => kind !== "error"),
  ];
}

export function completeRow(
  { ordinal, cells: found }: FoundRow,
  strings: SharedStrings,
  filledSlots: Budget,
): ImportWorkbookRow | null {
  const values = found.map(({ text, shared }) =>
    shared === null ? text : strings.read(shared),
  );

  if (
    found.every(
      ({ formula, marks }) =>
        formula === null && !marks.some(({ kind }) => kind === "error"),
    ) &&
    values.every((value) => isBlank(value))
  ) {
    return null;
  }

  const length = found.at(-1)?.column ?? 0;

  filledSlots.take(length - found.length);

  const cells = Array.from<string>({ length }).fill("");
  const marks: ImportWorkbookMark[] = [];
  const paddedColumns: number[] = [];
  const partialDates: number[] = [];
  const errorColumns: number[] = [];

  for (const [index, cell] of found.entries()) {
    const value = values[index] ?? "";
    const cellMarks = shownMarks(cell, value);

    cells[cell.column - 1] = cell.formula === null ? value : `=${cell.formula}`;
    marks.push(...cellMarks);

    if (cell.formula === null) {
      if (cell.padded) {
        paddedColumns.push(cell.column);
      }

      if (
        cellMarks.some(
          (mark) => mark.kind === "date" && mark.read && mark.partial,
        )
      ) {
        partialDates.push(cell.column);
      }

      if (cellMarks.some((mark) => mark.kind === "error")) {
        errorColumns.push(cell.column);
      }
    }
  }

  return {
    ordinal,
    cells,
    malformedColumns: [],
    ...(paddedColumns.length > 0 && { paddedColumns }),
    ...(partialDates.length > 0 && { partialDates }),
    ...(errorColumns.length > 0 && { errorColumns }),
    marks,
  };
}
