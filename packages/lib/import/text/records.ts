import type {
  ImportTextBounds,
  ImportTextResult,
  ImportTextRow,
  ImportTextSeparator,
} from "./types";

type CellBounds = Omit<ImportTextBounds, "maxRows">;

const encoder = new TextEncoder();

const CELL_END = {
  ",": /[,\r\n]/gu,
  ";": /[;\r\n]/gu,
  "\t": /[\t\r\n]/gu,
} satisfies Record<ImportTextSeparator, RegExp>;

function cellEnd(
  content: string,
  start: number,
  separator: ImportTextSeparator,
): number {
  const pattern = CELL_END[separator];

  pattern.lastIndex = start;

  return pattern.exec(content)?.index ?? content.length;
}

function closingQuote(content: string, start: number): number {
  let quote = content.indexOf('"', start);

  while (quote !== -1 && content[quote + 1] === '"') {
    quote = content.indexOf('"', quote + 2);
  }

  return quote;
}

function openingQuote(content: string, start: number): number {
  let position = start;

  while (content[position] === " ") {
    position += 1;
  }

  return content[position] === '"' ? position : -1;
}

function readCell(
  content: string,
  start: number,
  separator: ImportTextSeparator,
) {
  const open = openingQuote(content, start);

  if (open === -1) {
    const end = cellEnd(content, start, separator);

    return { value: content.slice(start, end), end, malformed: false };
  }

  const leading = content.slice(start, open);
  const quote = closingQuote(content, open + 1);
  const close = quote === -1 ? content.length : quote;

  const end =
    quote === -1 ? content.length : cellEnd(content, close + 1, separator);

  const trailing = content.slice(close + 1, end);

  const quoted = content.slice(open + 1, close).replaceAll('""', '"');

  return {
    value: leading + quoted + trailing,
    end,
    malformed: quote === -1 || leading !== "" || trailing !== "",
  };
}

function exceedsBytes(value: string, limit: number): boolean {
  if (value.length * 3 <= limit) {
    return false;
  }

  return value.length > limit || encoder.encode(value).length > limit;
}

function afterLineEnd(content: string, position: number): number {
  return content.startsWith("\r\n", position) ? position + 2 : position + 1;
}

function isLineEnd(character: string | undefined): boolean {
  return character === "\r" || character === "\n";
}

export function isBlank(value: string): boolean {
  return value.trim() === "";
}

export function* readRecords(
  content: string,
  separator: ImportTextSeparator,
  bounds: CellBounds,
): Generator<ImportTextResult<ImportTextRow>, void> {
  let position = 0;
  let ordinal = 0;
  let slots = 0;

  while (position < content.length) {
    ordinal += 1;

    if (isLineEnd(content[position])) {
      position = afterLineEnd(content, position);
      continue;
    }

    const cells: string[] = [];
    const malformedColumns: number[] = [];
    let open = true;

    while (open) {
      const cell = readCell(content, position, separator);

      slots += 1;

      if (cells.length === bounds.maxColumns) {
        yield { ok: false, code: "columns_exceeded" };

        return;
      }

      if (slots > bounds.maxSlots) {
        yield { ok: false, code: "slots_exceeded" };

        return;
      }

      if (exceedsBytes(cell.value, bounds.maxCellBytes)) {
        yield { ok: false, code: "cell_exceeded" };

        return;
      }

      cells.push(cell.value);

      if (cell.malformed) {
        malformedColumns.push(cells.length);
      }

      open = content[cell.end] === separator;
      position = open ? cell.end + 1 : afterLineEnd(content, cell.end);
    }

    yield { ok: true, value: { ordinal, cells, malformedColumns } };
  }
}
