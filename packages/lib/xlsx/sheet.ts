import { startsFormula } from "../csv";
import { MAIN_NAMESPACE, STYLE, XML_DECLARATION } from "./parts";
import { escapeText, holdsHalfCharacter } from "./text";
import { WorkbookWriteError } from "./types";
import type {
  WorkbookColumn,
  WorkbookPosition,
  WorkbookRow,
  WorkbookSheet,
} from "./types";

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

function checkCell(value: string, position: WorkbookPosition): void {
  if (value.length > MAX_CELL_LENGTH) {
    throw new WorkbookWriteError("cell_too_long", position);
  }

  if (holdsHalfCharacter(value)) {
    throw new WorkbookWriteError("text_not_storable", position);
  }
}

function cellXml(
  value: string,
  name: string,
  position: Required<WorkbookPosition>,
): string {
  if (value === "") {
    return "";
  }

  checkCell(value, position);

  const style = startsFormula(value) ? STYLE.protectedText : STYLE.text;

  return `<c r="${name}${position.row}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeText(value)}</t></is></c>`;
}

export function checkColumns({ columns }: WorkbookSheet, sheet: number): void {
  if (columns.length === 0) {
    throw new TypeError("A sheet needs at least one column");
  }

  if (columns.length > MAX_COLUMNS) {
    throw new WorkbookWriteError("columns_exceeded", { sheet });
  }

  for (const [
    index,
    { header, width = DEFAULT_COLUMN_WIDTH },
  ] of columns.entries()) {
    if (!(width > 0 && width <= MAX_COLUMN_WIDTH)) {
      throw new TypeError("A column width must be above 0 and at most 255");
    }

    checkCell(header, { sheet, row: 1, column: index + 1 });
  }
}

const columnXml = (
  { width = DEFAULT_COLUMN_WIDTH }: WorkbookColumn,
  index: number,
) =>
  `<col min="${index + 1}" max="${index + 1}" width="${width}" style="${STYLE.text}" customWidth="1"/>`;

async function* headerThenRows({
  columns,
  rows,
}: WorkbookSheet): AsyncGenerator<WorkbookRow, void> {
  yield columns.map(({ header }) => header);
  yield* rows;
}

export async function* sheetXml(
  source: WorkbookSheet,
  sheet: number,
  stop: AbortSignal,
): AsyncGenerator<string, void> {
  const names = source.columns.map((_column, index) => columnName(index));
  const selected = sheet === 1 ? ' tabSelected="1"' : "";
  let pending = `${XML_DECLARATION}<worksheet xmlns="${MAIN_NAMESPACE}"><sheetViews><sheetView${selected} workbookViewId="0"/></sheetViews><cols>`;
  let row = 0;

  for (const [index, column] of source.columns.entries()) {
    pending += columnXml(column, index);

    if (pending.length >= CHUNK_LENGTH) {
      yield pending;
      pending = "";
    }
  }

  pending += "</cols><sheetData>";

  for await (const values of headerThenRows(source)) {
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
