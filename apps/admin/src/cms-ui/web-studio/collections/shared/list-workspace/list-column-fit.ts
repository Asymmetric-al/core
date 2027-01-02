import type { ColumnVisibility } from "./payload-list-grid";

const DEFAULT_COLUMN_SIZE = 150;

const TIGHT_COLUMN_SIZES = new Map([
  ["slug", 96],
  ["createdAt", 128],
  ["updatedAt", 128],
]);

type SizedColumn = { id?: string; size?: number };

export type ColumnFit = "all" | "needed" | "tight";

const isNeeded = ({ id = "" }: SizedColumn, optional: ReadonlySet<string>) =>
  !optional.has(id);

const tightSize = ({ id = "", size }: SizedColumn) =>
  TIGHT_COLUMN_SIZES.get(id) ?? size;

export function chooseColumnFit({
  columns,
  optional,
  visibility,
  room,
}: {
  columns: readonly SizedColumn[];
  optional: ReadonlySet<string>;
  visibility: ColumnVisibility;
  room: number | null;
}): ColumnFit {
  let all = 0;
  let needed = 0;
  let tight = 0;

  for (const column of columns) {
    if (visibility[column.id ?? ""] !== false) {
      const size = column.size ?? DEFAULT_COLUMN_SIZE;

      all += size;

      if (isNeeded(column, optional)) {
        needed += size;
        tight += tightSize(column) ?? size;
      }
    }
  }

  if (room === null || all <= room) {
    return "all";
  }

  return needed > room && tight <= room ? "tight" : "needed";
}

export function dropOptionalColumns<Column extends SizedColumn>(
  columns: readonly Column[],
  optional: ReadonlySet<string>,
  isTight: boolean,
): Column[] {
  const needed = columns.filter((column) => isNeeded(column, optional));

  return isTight
    ? needed.map((column) => ({ ...column, size: tightSize(column) }))
    : needed;
}
