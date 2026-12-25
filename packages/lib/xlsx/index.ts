import "server-only";

import { fixedParts, sheetEntryPath } from "./parts";
import { checkColumns, sheetXml } from "./sheet";
import { WorkbookWriteError } from "./types";
import type { WorkbookSheet } from "./types";
import { zipArchive } from "./zip";

export { WorkbookWriteError } from "./types";

export type {
  WorkbookColumn,
  WorkbookPosition,
  WorkbookRow,
  WorkbookSheet,
  WorkbookWriteErrorCode,
} from "./types";

const MAX_SHEET_NAME_LENGTH = 31;
const FORBIDDEN_IN_SHEET_NAME = /[/\\?*:[\]\p{Cc}\p{Cs}\uFFFE\uFFFF]|^'|'$/u;

const canNameSheet = (name: string) =>
  name.trim() !== "" &&
  name.length <= MAX_SHEET_NAME_LENGTH &&
  name.toLowerCase() !== "history" &&
  !FORBIDDEN_IN_SHEET_NAME.test(name);

function checkSheets(sheets: readonly WorkbookSheet[]): void {
  if (sheets.length === 0) {
    throw new TypeError("A workbook needs at least one sheet");
  }

  const names = new Set<string>();

  for (const [index, source] of sheets.entries()) {
    const sheet = index + 1;
    const name = source.name.toLowerCase();

    if (!canNameSheet(source.name)) {
      throw new WorkbookWriteError("sheet_name_refused", { sheet });
    }

    if (names.has(name)) {
      throw new WorkbookWriteError("sheet_name_repeated", { sheet });
    }

    names.add(name);
    checkColumns(source, sheet);
  }
}

export function writeWorkbook(
  sheets: readonly WorkbookSheet[],
): ReadableStream<Uint8Array<ArrayBuffer>> {
  checkSheets(sheets);

  const stop = new AbortController();

  const bytes = zipArchive([
    ...fixedParts(sheets),
    ...sheets.map((source, index) => ({
      path: sheetEntryPath(index),
      chunks: sheetXml(source, index + 1, stop.signal),
    })),
  ]);

  return new ReadableStream(
    {
      async pull(controller) {
        const next = await bytes.next();

        if (next.done === true) {
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      },
      async cancel() {
        stop.abort();
        await bytes.return();
      },
    },
    { highWaterMark: 0 },
  );
}
