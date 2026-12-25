import { setImmediate as nextTurn } from "node:timers/promises";

import type { ImportTargetProfile, ImportTextFailure } from "../text";
import { createRowCollector } from "../text/reader";
import { createSheetBudgets, resolveWorkbookProfile } from "./bounds";
import type { SheetBudgets, WorkbookBounds, WorkbookProfile } from "./bounds";
import { openWorkbook } from "./package";
import type { OpenSheet, OpenWorkbook } from "./package";
import { completeRow, sheetRows } from "./sheet";
import type { SheetTables } from "./sheet";
import { WorkbookStopError } from "./stop";
import { readMergedCells, readSharedStrings, readStyles } from "./tables";
import type { MergedCells } from "./tables";
import type {
  ImportWorkbookBytes,
  ImportWorkbookContents,
  ImportWorkbookFailure,
  ImportWorkbookGroup,
  ImportWorkbookOptions,
  ImportWorkbookResult,
  ImportWorkbookRow,
  ImportWorkbookSelection,
  ImportWorkbookSource,
} from "./types";

export const IMPORT_WORKBOOK_PARSER_VERSION = "xlsx-1";

const FIRST_ROWS = 10;
const GROUP_BYTES = 262_144;
const SLOT_BYTES = 8;

const NOTHING_MERGED: MergedCells = { covers: () => false };

function failure({ code }: ImportTextFailure): ImportWorkbookFailure {
  if (code === "review_stale") {
    throw new TypeError("A reading has no review");
  }

  return { ok: false, code };
}

async function openSheet(
  source: ImportWorkbookBytes,
  { sheet: ordinal }: ImportWorkbookSelection,
  bounds: WorkbookBounds,
) {
  const workbook = await openWorkbook(source, bounds);
  const sheet = workbook.sheets.find((known) => known.ordinal === ordinal);

  if (sheet === undefined || sheet.member === null) {
    throw new WorkbookStopError("sheet_unknown");
  }

  const { budget, from1904 } = workbook;
  const merged = await readMergedCells(sheet.member, bounds, budget);
  const strings = await readSharedStrings(workbook.strings, bounds, budget);
  const styles = await readStyles(workbook.styles, bounds, budget);
  const tables: SheetTables = { strings, styles, from1904 };

  return { workbook, sheet, member: sheet.member, merged, tables };
}

export async function readWorkbookSheets(
  source: ImportWorkbookBytes,
  profile: ImportTargetProfile,
): Promise<ImportWorkbookResult<ImportWorkbookContents>> {
  const { bounds } = resolveWorkbookProfile(profile);

  try {
    const { sheets, ignored } = await openWorkbook(source, bounds);

    return {
      ok: true,
      value: {
        sheets: sheets.map(({ ordinal, name, visibility, selectable }) => ({
          ordinal,
          name,
          visibility,
          selectable,
        })),
        ignored,
      },
    };
  } catch (error) {
    if (error instanceof WorkbookStopError) {
      return { ok: false, code: error.code };
    }

    throw error;
  }
}

async function* completeRows(
  { member, merged, tables }: Awaited<ReturnType<typeof openSheet>>,
  { headerRow, groupBytes }: { headerRow: number; groupBytes: number },
  bounds: WorkbookBounds,
  budgets: SheetBudgets,
): AsyncGenerator<readonly ImportWorkbookRow[], void> {
  let rows: ImportWorkbookRow[] = [];
  let bytes = 0;
  let width = 0;

  for await (const block of sheetRows(
    member,
    tables,
    bounds,
    merged,
    budgets,
  )) {
    for (const found of block) {
      budgets.text.take(found.bytes);

      const row = completeRow(
        found,
        tables.strings,
        width,
        budgets.filledSlots,
      );

      bytes += found.bytes;

      if (row !== null) {
        if (row.ordinal === headerRow) {
          width = row.cells.length;
        }

        rows.push(row);
        bytes += row.cells.length * SLOT_BYTES;
      }

      if (bytes >= groupBytes) {
        await nextTurn();

        yield rows;

        rows = [];
        bytes = 0;
      }
    }
  }

  yield rows;
}

export async function readFirstWorkbookRows(
  source: ImportWorkbookBytes,
  selection: ImportWorkbookSelection,
  profile: ImportTargetProfile,
): Promise<ImportWorkbookResult<readonly ImportWorkbookRow[]>> {
  const { bounds } = resolveWorkbookProfile(profile);
  const rows: ImportWorkbookRow[] = [];

  try {
    const opened = await openSheet(source, selection, bounds);

    for await (const group of completeRows(
      opened,
      { headerRow: 0, groupBytes: 1 },
      bounds,
      createSheetBudgets(bounds),
    )) {
      rows.push(...group);

      if (rows.length === FIRST_ROWS) {
        break;
      }
    }

    return { ok: true, value: rows };
  } catch (error) {
    if (error instanceof WorkbookStopError) {
      return { ok: false, code: error.code };
    }

    throw error;
  }
}

async function countOtherSheets(
  { sheets }: OpenWorkbook,
  chosen: OpenSheet,
  tables: SheetTables,
  bounds: WorkbookBounds,
  budgets: SheetBudgets,
): Promise<void> {
  for (const { member, ordinal } of sheets) {
    if (member !== null && ordinal !== chosen.ordinal) {
      const rows = sheetRows(member, tables, bounds, NOTHING_MERGED, budgets);
      let row = await rows.next();

      while (row.done !== true) {
        row = await rows.next();
      }
    }
  }
}

function countFormulas(rows: readonly ImportWorkbookRow[]): number {
  let count = 0;

  for (const { marks } of rows) {
    count += marks.filter(({ kind }) => kind === "formula").length;
  }

  return count;
}

async function* readGroups(
  source: ImportWorkbookSource,
  { sheet: ordinal, headerRow }: ImportWorkbookOptions,
  { target, bounds }: WorkbookProfile,
): AsyncGenerator<ImportWorkbookResult<ImportWorkbookGroup>, void> {
  const opened = await openSheet(source, { sheet: ordinal }, bounds);
  const { workbook, sheet, tables } = opened;
  const budgets = createSheetBudgets(bounds);

  const collector = createRowCollector<ImportWorkbookRow>(headerRow, target);
  let formulaCells = 0;

  for await (const rows of completeRows(
    opened,
    { headerRow, groupBytes: GROUP_BYTES },
    bounds,
    budgets,
  )) {
    formulaCells += countFormulas(rows);

    const group = collector.read(
      rows.map((value) => ({ ok: true, value }) as const),
    );

    if (!group.ok) {
      yield failure(group);

      return;
    }

    if (collector.headerFails()) {
      yield { ok: false, code: "columns_unresolved" };

      return;
    }

    if (group.value.length > 0) {
      yield { ok: true, value: { kind: "rows", rows: group.value } };
    }
  }

  await countOtherSheets(workbook, sheet, tables, bounds, budgets);

  const summary = collector.finish(source, {
    parserVersion: IMPORT_WORKBOOK_PARSER_VERSION,
    format: "xlsx" as const,
    sheet: { ordinal: sheet.ordinal, name: sheet.name },
    formulaCells,
  });

  yield summary.ok
    ? { ok: true, value: { kind: "end", text: summary.value } }
    : failure(summary);
}

async function* stoppedByCode(
  groups: AsyncGenerator<ImportWorkbookResult<ImportWorkbookGroup>, void>,
): AsyncGenerator<ImportWorkbookResult<ImportWorkbookGroup>, void> {
  try {
    yield* groups;
  } catch (error) {
    if (!(error instanceof WorkbookStopError)) {
      throw error;
    }

    yield { ok: false, code: error.code };
  }
}

export function readWorkbookInParts(
  source: ImportWorkbookSource,
  options: ImportWorkbookOptions,
  profile: ImportTargetProfile,
): AsyncGenerator<ImportWorkbookResult<ImportWorkbookGroup>, void> {
  return stoppedByCode(
    readGroups(source, options, resolveWorkbookProfile(profile)),
  );
}
