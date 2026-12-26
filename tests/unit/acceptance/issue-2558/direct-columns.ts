import {
  createColumnsReader,
  filledCells,
  holdsIdentifier,
  keptHeadings,
  withoutExamples,
} from "../../../../packages/lib/import/cells";
import { readTextInParts } from "../../../../packages/lib/import/text";
import type {
  ImportTargetProfile,
  ImportTextOptions,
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
  options: ImportTextOptions,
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
  const all = await readBelow(bytes, { ...options, headerRow: 0 }, profile);
  const offered = (all?.rows ?? []).slice(0, 10);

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

      return {
        row,
        rowCount: read.text.rowCount,
        columns: read.text.columns.map(
          ({ ordinal, header: _, ...column }, index) => {
            const found = findings.found(ordinal);

            return {
              ...column,
              column: ordinal,
              header: kept[index] ?? `Column ${ordinal}`,
              found: isBare(index) ? withoutExamples(found) : found,
              examples: isBare(index)
                ? []
                : read.rows
                    .map(({ cells }) => (cells[ordinal - 1] ?? "").trim())
                    .filter(
                      (cell) =>
                        cell !== "" && holdsIdentifier(cell) === undefined,
                    )
                    .slice(0, 3)
                    .map(cutOff),
            };
          },
        ),
      };
    }),
  );
}
