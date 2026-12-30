import {
  createColumnsReader,
  createNumberTest,
  filledCells,
  holdsIdentifier,
  keptHeadings,
  refusedColumns,
  withoutExamples,
} from "../../../../packages/lib/import/cells";
import { readTextInParts } from "../../../../packages/lib/import/text";
import type {
  ImportTargetProfile,
  ImportTextOptions,
  ImportTextPartOptions,
} from "../../../../packages/lib/import/text";
import { partsOf } from "./memory-custody";

const cutOff = (cell: string) => {
  const text = cell.replaceAll(/\s+/gu, " ");

  return text.replace(
    /^(.{60}).+$/su,
    (_, start: string) => `${start.trimEnd()}…`,
  );
};

const readBelow = async (
  bytes: Uint8Array,
  options: ImportTextPartOptions,
  profile: ImportTargetProfile,
) => {
  const source = {
    sourceRef: "file",
    sourceDigest: "digest",
    parts: partsOf(bytes),
  };

  const rows: { ordinal: number; cells: readonly string[]; even: boolean }[] =
    [];

  for await (const group of readTextInParts(source, options, profile)) {
    if (!group.ok) {
      return null;
    }

    if (group.value.kind === "end") {
      return { rows, text: group.value.text };
    }

    rows.push(
      ...group.value.rows.map(({ ordinal, cells, malformedColumns }) => ({
        ordinal,
        cells,
        even: malformedColumns.length === 0,
      })),
    );
  }

  return null;
};

export async function readDirectly(
  bytes: Uint8Array,
  options: Omit<ImportTextOptions, "headerRow">,
  profile: ImportTargetProfile,
) {
  const all = await readBelow(
    bytes,
    { ...options, headerRow: 0, findingHeader: true },
    profile,
  );

  const offered = (all?.rows ?? []).slice(0, 10);

  const populated = new Set<number>();

  for (const { cells } of all?.rows ?? []) {
    for (const [index, cell] of cells.entries()) {
      if (cell.trim() !== "") {
        populated.add(index + 1);
      }
    }
  }

  const mayBeRefused = offered.map(({ cells }, place) =>
    createNumberTest(
      new Set(
        refusedColumns(
          cells,
          offered.slice(0, place).map((above) => above.cells),
        ).map((refused) => refused?.kind),
      ),
    ),
  );

  const lastOffered = offered.at(-1)?.ordinal ?? 0;

  return await Promise.all(
    offered.map(async ({ ordinal: row, cells: names }, place) => {
      const below = offered.slice(place + 1);

      if (
        filledCells(names) === 1 &&
        below.some(({ cells }) => filledCells(cells) > 1)
      ) {
        return { row, code: "header_row_names_one_column" };
      }

      const read = await readBelow(
        bytes,
        { ...options, headerRow: row },
        profile,
      );

      if (
        read === null ||
        names.some((name) => holdsIdentifier(name) !== undefined)
      ) {
        return { row, code: "header_row_not_usable" };
      }

      const findings = createColumnsReader(() => ({}));
      findings.add(read.rows);

      const isEven = read.rows.every(
        ({ cells, even }) => even && cells.length === names.length,
      );

      const kept = keptHeadings(
        names,
        offered.slice(0, place).map(({ cells }) => cells),
      );

      const isProtected = read.text.columns.map(
        ({ ordinal, refused }) =>
          refused !== undefined || findings.found(ordinal).doubt !== null,
      );

      const isBare = (index: number) =>
        isProtected[index] === true || (!isEven && isProtected.includes(true));

      const mayHaveMoved = (cell: string, ordinal: number) =>
        isProtected.includes(true) &&
        (ordinal > lastOffered
          ? mayBeRefused.some((isNumber) => isNumber(cell))
          : mayBeRefused[place]?.(cell) === true);

      return {
        row,
        rowCount: read.text.rowCount,
        columns: read.text.columns.flatMap(
          ({ ordinal, header: _, ...column }, index) => {
            if (!populated.has(ordinal)) {
              return [];
            }

            const found = findings.found(ordinal);

            return [
              {
                ...column,
                column: ordinal,
                header: kept[index] ?? `Column ${ordinal}`,
                found: isBare(index) ? withoutExamples(found) : found,
                examples: isBare(index)
                  ? []
                  : read.rows
                      .flatMap(({ ordinal: at, cells }) => {
                        const cell = (cells[ordinal - 1] ?? "").trim();

                        return cell === "" ||
                          holdsIdentifier(cell) !== undefined ||
                          mayHaveMoved(cell, at)
                          ? []
                          : [cell];
                      })
                      .slice(0, 3)
                      .map(cutOff),
              },
            ];
          },
        ),
      };
    }),
  );
}
