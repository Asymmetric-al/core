import { setTimeout as sleep } from "node:timers/promises";

import type { ImportFileAccepted } from "@asym/lib/import/profiles";
import type {
  ImportWorkbookErrorCode,
  ImportWorkbookGroup,
  ImportWorkbookOptions,
  ImportWorkbookSource,
} from "@asym/lib/import/xlsx";

import type { FileSheet } from "./import-file-records";
import { readRowFacts } from "./row-facts";
import type { Read, RowFacts } from "./row-facts";

export type WorkbookCode = ImportWorkbookErrorCode;

export type SheetOptions = ImportWorkbookOptions;

type Keep = (() => Promise<void>) | undefined;

const KEEP_EVERY_MS = 1000;

const openReader = async () => await import("@asym/lib/import/xlsx");

function controlledRead(source: ImportWorkbookSource, keep: Keep) {
  const reading = new AbortController();

  const checkpoint = async () => {
    reading.signal.throwIfAborted();
    await source.checkpoint?.();
    reading.signal.throwIfAborted();
  };

  async function keptWhile<Value>(work: Promise<Value>): Promise<Value> {
    if (keep === undefined) {
      return await work;
    }

    const waiting = new AbortController();
    const done = work.then(() => true);

    try {
      while (
        !(await Promise.race([
          done,
          sleep(KEEP_EVERY_MS, false, { signal: waiting.signal }),
        ]))
      ) {
        await keep();
      }

      return await work;
    } catch (error) {
      reading.abort(error);
      await Promise.allSettled([work]);

      throw error;
    } finally {
      waiting.abort();
    }
  }

  return { file: { ...source, checkpoint }, keptWhile };
}

export async function listSheets(
  accepted: ImportFileAccepted,
  source: ImportWorkbookSource,
  keep?: Keep,
): Promise<Read<readonly FileSheet[], WorkbookCode>> {
  const { readWorkbookSheets } = await openReader();

  const { file, keptWhile } = controlledRead(source, keep);
  const listed = await keptWhile(readWorkbookSheets(file, accepted.target));

  return listed.ok
    ? {
        ok: true,
        value: listed.value.sheets.flatMap(
          ({ ordinal, name, visibility, selectable }) =>
            selectable
              ? [{ ordinal, name, hidden: visibility !== "visible" }]
              : [],
        ),
      }
    : listed;
}

export async function* readSheet(
  accepted: ImportFileAccepted,
  source: ImportWorkbookSource,
  options: SheetOptions,
  keep?: Keep,
): AsyncGenerator<Read<ImportWorkbookGroup, WorkbookCode>, void> {
  const { readWorkbookInParts } = await openReader();

  const { file, keptWhile } = controlledRead(source, keep);
  const groups = readWorkbookInParts(file, options, accepted.target);

  try {
    let next = await keptWhile(groups.next());

    while (next.done !== true) {
      yield next.value;
      await keep?.();
      next = await keptWhile(groups.next());
    }
  } finally {
    await groups.return();
  }
}

export async function readSheetFacts(
  accepted: ImportFileAccepted,
  source: ImportWorkbookSource,
  sheet: number,
  keep?: Keep,
): Promise<
  Read<
    RowFacts & { readonly formulaCells: number },
    WorkbookCode | "first_rows_too_large"
  >
> {
  const read = await readRowFacts(
    readSheet(
      accepted,
      source,
      { sheet, headerRow: 0, findingHeader: true },
      keep,
    ),
    {
      accepted,
      keep,
      uploadId: source.sourceRef,
    },
  );

  if (!read.ok) {
    return read;
  }

  const { rowCount, columnEnds, headerReads, end } = read.value;

  return {
    ok: true,
    value: {
      rowCount,
      columnEnds,
      headerReads,
      formulaCells: end.formulaCells,
    },
  };
}
