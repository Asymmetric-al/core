export type Column = string | number | boolean | null | readonly Column[] | Row;

export type Row = { readonly [column: string]: Column | undefined };

export function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isColumn(value: unknown): value is Column {
  if (Array.isArray(value)) {
    return value.every(isColumn);
  }

  if (typeof value === "object" && value !== null) {
    return Object.values(value).every(
      (column) => column === undefined || isColumn(column),
    );
  }

  return (
    value === null ||
    isText(value) ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

export function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && isColumn(value);
}
