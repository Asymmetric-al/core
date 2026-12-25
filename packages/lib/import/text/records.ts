import type {
  ImportTextBounds,
  ImportTextErrorCode,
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

const byteLength = (value: string) => encoder.encode(value).length;

function exceedsBytes(value: string, limit: number): boolean {
  if (value.length * 3 <= limit) {
    return false;
  }

  return value.length > limit || byteLength(value) > limit;
}

type CellPhase = "opening" | "plain" | "quoted" | "closing" | "trailing";

function createCellReader(separator: ImportTextSeparator) {
  let phase: CellPhase = "opening";
  let value = "";
  let malformed = false;

  const open = (content: string, start: number): number => {
    let position = start;

    while (content[position] === " ") {
      position += 1;
    }

    value += content.slice(start, position);

    if (position === content.length) {
      return position;
    }

    if (content[position] !== '"') {
      phase = "plain";

      return position;
    }

    phase = "quoted";
    malformed = value !== "";

    return position + 1;
  };

  const resolveQuote = (content: string, position: number): number => {
    if (position === content.length) {
      return position;
    }

    if (content[position] !== '"') {
      phase = "trailing";

      return position;
    }

    phase = "quoted";
    value += '"';

    return position + 1;
  };

  const readQuoted = (content: string, start: number): number => {
    const quote = closingQuote(content, start);
    const close = quote === -1 ? content.length : quote;

    value += content.slice(start, close).replaceAll('""', '"');

    if (quote === -1) {
      return close;
    }

    phase = "closing";

    return resolveQuote(content, close + 1);
  };

  const readToEnd = (content: string, start: number): number => {
    const end = cellEnd(content, start, separator);

    value += content.slice(start, end);
    malformed ||= phase === "trailing" && end > start;

    return end;
  };

  return {
    read(content: string, start: number): number {
      let position = start;

      if (phase === "opening") {
        position = open(content, position);
      } else if (phase === "closing") {
        position = resolveQuote(content, position);
      }

      if (phase === "quoted") {
        position = readQuoted(content, position);
      }

      return phase === "plain" || phase === "trailing"
        ? readToEnd(content, position)
        : position;
    },
    current: () => value,
    exceeds: (limit: number) => exceedsBytes(value, limit),
    take() {
      const cell = { value, malformed: malformed || phase === "quoted" };

      phase = "opening";
      value = "";
      malformed = false;

      return cell;
    },
  };
}

function isLineEnd(character: string | undefined): boolean {
  return character === "\r" || character === "\n";
}

export function isBlank(value: string): boolean {
  return value.trim() === "";
}

function createRowMeter(limit: number) {
  let units = 0;
  let bytes: number | null = null;

  return {
    exceeds(cells: readonly string[], open: string): boolean {
      const length = units + open.length;

      if (length * 3 <= limit) {
        return false;
      }

      bytes ??= cells.reduce((total, cell) => total + byteLength(cell), 0);

      return length > limit || bytes + byteLength(open) > limit;
    },
    add(cell: string) {
      units += cell.length;

      if (bytes !== null) {
        bytes += byteLength(cell);
      }
    },
    reset() {
      units = 0;
      bytes = null;
    },
  };
}

export function createRecordReader(
  separator: ImportTextSeparator,
  bounds: CellBounds,
) {
  const cell = createCellReader(separator);
  const row = createRowMeter(bounds.maxRowBytes ?? Number.POSITIVE_INFINITY);
  let cells: string[] | null = null;
  let malformedColumns: number[] = [];
  let ordinal = 0;
  let slots = 0;
  let afterReturn = false;

  const startCell = (index: number): ImportTextErrorCode | null => {
    slots += 1;

    if (index === bounds.maxColumns) {
      return "columns_exceeded";
    }

    return slots > bounds.maxSlots ? "slots_exceeded" : null;
  };

  const skipLineFeed = (content: string, position: number): number => {
    if (!afterReturn || position === content.length) {
      return position;
    }

    afterReturn = false;

    return content[position] === "\n" ? position + 1 : position;
  };

  const afterLineEnd = (content: string, position: number): number => {
    afterReturn = content[position] === "\r";

    return skipLineFeed(content, Math.min(position + 1, content.length));
  };

  return function* read(
    content: string,
    last: boolean,
  ): Generator<ImportTextResult<ImportTextRow>, void> {
    const cutOff = () => last && cells !== null;
    let position = skipLineFeed(content, 0);

    while (position < content.length || cutOff()) {
      if (cells === null) {
        ordinal += 1;

        if (isLineEnd(content[position])) {
          position = afterLineEnd(content, position);
          continue;
        }

        cells = [];
        malformedColumns = [];
        row.reset();

        const refused = startCell(0);

        if (refused !== null) {
          yield { ok: false, code: refused };

          return;
        }
      }

      const end = cell.read(content, position);

      if (cell.exceeds(bounds.maxCellBytes)) {
        yield { ok: false, code: "cell_exceeded" };

        return;
      }

      if (row.exceeds(cells, cell.current())) {
        yield { ok: false, code: "row_exceeded" };

        return;
      }

      if (end === content.length && !last) {
        return;
      }

      const { value, malformed } = cell.take();

      cells.push(value);
      row.add(value);

      if (malformed) {
        malformedColumns.push(cells.length);
      }

      if (content[end] === separator) {
        const refused = startCell(cells.length);

        if (refused !== null) {
          yield { ok: false, code: refused };

          return;
        }

        position = end + 1;
      } else {
        yield { ok: true, value: { ordinal, cells, malformedColumns } };

        cells = null;
        position = afterLineEnd(content, end);
      }
    }
  };
}
