export type Column = string | number | boolean | null | readonly Column[] | Row;

export type Row = { readonly [column: string]: Column | undefined };

export function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isColumn(value: unknown): value is Column {
  if (Array.isArray(value)) {
    for (const column of value) {
      if (!isColumn(column)) return false;
    }
    return true;
  }

  if (typeof value !== "object" || value === null) {
    return (
      value === null ||
      isText(value) ||
      typeof value === "number" ||
      typeof value === "boolean"
    );
  }

  const prototype = Reflect.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return false;

  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (property) =>
      "value" in property &&
      (property.value === undefined || isColumn(property.value)),
  );
}

export function isRow(value: unknown): value is Row {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    isColumn(value)
  );
}
