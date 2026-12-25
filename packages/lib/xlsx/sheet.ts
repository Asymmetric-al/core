import { startsFormula } from "../csv";
import { MAIN_NAMESPACE, STYLE, XML_DECLARATION } from "./parts";
import { escapeText, holdsHalfCharacter } from "./text";
import { WorkbookWriteError } from "./types";
import type { WorkbookPosition, WorkbookSheet } from "./types";

const MAX_CELL_LENGTH = 32_767;
const MAX_COLUMNS = 16_384;
const MAX_ROWS = 1_048_576;
const MAX_COLUMN_WIDTH = 255;
const DEFAULT_COLUMN_WIDTH = 20;
const CHUNK_LENGTH = 131_072;

function columnName(index: number): string {
  const letter = String.fromCodePoint(65 + (index % 26));

  return index < 26 ? letter : columnName(Math.floor(index / 26) - 1) + letter;
}

function cellXml(
  value: string,
  name: string,
  position: Required<WorkbookPosition>,
): string {
  if (value === "") {
    return "";
  }

  if (value.length > MAX_CELL_LENGTH) {
    throw new WorkbookWriteError("cell_too_long", position);
  }

  if (holdsHalfCharacter(value)) {
    throw new WorkbookWriteError("text_not_storable", position);
  }

  const style = startsFormula(value) ? STYLE.protectedText : STYLE.text;

  return `<c r="${name}${position.row}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeText(value)}</t></is></c>`;
}

interface SheetStart {
  readonly names: readonly string[];
  readonly xml: string;
}

export function sheetStart(
  { columns }: WorkbookSheet,
  sheet: number,
): SheetStart {
  if (columns.length === 0) {
    throw new TypeError("A sheet needs at least one column");
  }

  if (columns.length > MAX_COLUMNS) {
    throw new WorkbookWriteError("columns_exceeded", { sheet });
  }

  const names = columns.map((_column, index) => columnName(index));

  const formats = columns.map(({ width = DEFAULT_COLUMN_WIDTH }, index) => {
    if (!(width > 0 && width <= MAX_COLUMN_WIDTH)) {
      throw new TypeError("A column width must be above 0 and at most 255");
    }

    return `<col min="${index + 1}" max="${index + 1}" width="${width}" style="${STYLE.text}" customWidth="1"/>`;
  });

  const headers = columns.map(({ header }, index) =>
    cellXml(header, names[index] ?? "", { sheet, row: 1, column: index + 1 }),
  );

  return {
    names,
    xml: `${XML_DECLARATION}<worksheet xmlns="${MAIN_NAMESPACE}"><cols>${formats.join("")}</cols><sheetData><row r="1">${headers.join("")}</row>`,
  };
}

export async function* sheetXml(
  source: WorkbookSheet,
  sheet: number,
  stop: AbortSignal,
): AsyncGenerator<string, void> {
  const { names, xml } = sheetStart(source, sheet);
  let pending = xml;
  let row = 1;

  for await (const values of source.rows) {
    if (stop.aborted) {
      return;
    }

    row += 1;

    if (row > MAX_ROWS) {
      throw new WorkbookWriteError("rows_exceeded", { sheet, row });
    }

    if (values.length > names.length) {
      throw new WorkbookWriteError("columns_exceeded", { sheet, row });
    }

    if (values.every((value) => value === "")) {
      continue;
    }

    pending += `<row r="${row}">`;

    for (const [index, name] of names.entries()) {
      pending += cellXml(values[index] ?? "", name, {
        sheet,
        row,
        column: index + 1,
      });

      if (pending.length >= CHUNK_LENGTH) {
        yield pending;
        pending = "";
      }
    }

    pending += "</row>";
  }

  yield `${pending}</sheetData></worksheet>`;
}
