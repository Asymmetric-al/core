import type { WorkbookBounds } from "./bounds";
import { readDate } from "./dates";
import { LAST_COLUMN, LAST_ROW, readPlace } from "./references";
import { WorkbookStopError } from "./stop";
import { MAIN_NAMESPACE } from "./tables";
import type { CellStyles, MergedCells, SharedStrings } from "./tables";
import { createTextReader } from "./text";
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
}

interface ReadCell extends CellValue {
  readonly marks: readonly ImportWorkbookMark[];
}

export interface FoundRow {
  readonly ordinal: number;
  readonly bytes: number;
  readonly cells: readonly FoundCell[];
  readonly marks: readonly ImportWorkbookMark[];
}

export interface SheetTables {
  readonly strings: SharedStrings;
  readonly styles: CellStyles;
  readonly from1904: boolean;
}

export interface SlotCount {
  slots: number;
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

const SHORTEST_SHARED_SLICE = 13;

const textOnly = (text: string): CellValue => ({ text, shared: null });

const detached = (text: string) =>
  text.length < SHORTEST_SHARED_SLICE ? text : Buffer.from(text).toString();

function damaged(): never {
  throw new WorkbookStopError("workbook_damaged");
}

function createCellReader(
  { strings, styles, from1904 }: SheetTables,
  bounds: WorkbookBounds,
) {
  const saved = createTextReader(bounds);
  const formula = createTextReader(bounds);
  const inline = createTextReader(bounds);
  let type = "n";
  let style = "none";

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
      return saved.started() ? damaged() : textOnly(detached(inline.take()));
    }

    if (inline.started()) {
      damaged();
    }

    return plainValue(saved.started() ? saved.take() : "");
  };

  const asDate = (stored: string): string | null =>
    style === "day" ? readDate(stored, from1904) : null;

  const holdsDate = ({ text }: CellValue) =>
    type === "n" && style !== "none" && text !== "";

  const readFormula = (column: number, found: CellValue): ReadCell => {
    const missing = found.text === "" && type !== "str";
    const failed = type === "e" ? "error" : "value";

    const value =
      found.shared === null ? found.text : strings.read(found.shared);

    return {
      ...textOnly(`=${formula.take()}`),
      marks: [
        {
          kind: "formula",
          column,
          saved: missing ? "missing" : failed,
          value: holdsDate(found) ? (asDate(value) ?? value) : value,
        },
      ],
    };
  };

  const readPlain = (column: number, found: CellValue): ReadCell => {
    if (type === "e") {
      return { ...found, marks: [{ kind: "error", column }] };
    }

    if (!holdsDate(found)) {
      return { ...found, marks: [] };
    }

    const { text: stored } = found;
    const date = asDate(stored);

    return {
      ...textOnly(date ?? stored),
      marks: [{ kind: "date", column, stored, read: date !== null }],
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
      style = "none";

      if (styles !== null) {
        style =
          styles[Number(s ?? 0)] ?? (s === undefined ? "none" : damaged());
      }

      saved.clear();
      formula.clear();
      inline.clear();
    },
    close(column: number): ReadCell {
      const found = readValue();

      return formula.started()
        ? readFormula(column, found)
        : readPlain(column, found);
    },
    children: {
      v: { open: startOnce(saved), text: saved.add },
      f: { open: startOnce(formula), text: formula.add },
      is: {
        open: startOnce(inline),
        children: {
          t: { text: inline.add },
          r: { children: { t: { text: inline.add } } },
        },
      },
    },
  };
}

function createRowReader(
  tables: SheetTables,
  bounds: WorkbookBounds,
  merged: MergedCells,
  count: SlotCount,
) {
  const cell = createCellReader(tables, bounds);
  let rows: FoundRow[] = [];
  let ordinal = 0;
  let column = 0;
  let bytes = 0;
  let cells: FoundCell[] = [];
  let marks: ImportWorkbookMark[] = [];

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

    count.slots += 1;

    if (count.slots > bounds.maxSlots) {
      throw new WorkbookStopError("slots_exceeded");
    }

    ({ column } = place);
    cell.open(attributes);
  };

  const closeCell = () => {
    const { text, shared, marks: found } = cell.close(column);

    if (
      (text === "" && found.length === 0) ||
      merged.covers({ row: ordinal, column })
    ) {
      return;
    }

    bytes +=
      shared === null
        ? Buffer.byteLength(text)
        : (tables.strings.bytesOf(shared) ?? 0);

    for (const mark of found) {
      bytes += mark.kind === "formula" ? Buffer.byteLength(mark.value) : 0;
      marks.push(mark);
    }

    if (bytes > bounds.workbook.maxRowBytes) {
      throw new WorkbookStopError("row_exceeded");
    }

    cells.push({ column, text, shared });
  };

  return {
    root: {
      worksheet: {
        children: {
          sheetData: {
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
                  marks = [];
                },
                close: () => {
                  if (cells.length > 0) {
                    rows.push({ ordinal, bytes, cells, marks });
                  }
                },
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
  count: SlotCount,
): AsyncGenerator<readonly FoundRow[], void> {
  const reader = createRowReader(tables, bounds, merged, count);

  for await (const _block of parseXml(
    member,
    { namespace: MAIN_NAMESPACE, root: reader.root },
    bounds,
  )) {
    yield reader.take();
  }
}

export function completeRow(
  { ordinal, cells: found, marks }: FoundRow,
  strings: SharedStrings,
  width: number,
): ImportWorkbookRow {
  const cells = Array.from<string>({
    length: Math.max(width, found.at(-1)?.column ?? 0),
  }).fill("");

  for (const { column, text, shared } of found) {
    cells[column - 1] = shared === null ? text : strings.read(shared);
  }

  return { ordinal, cells, malformedColumns: [], marks };
}
