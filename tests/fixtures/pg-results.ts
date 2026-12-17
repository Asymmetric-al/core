import { isRecord } from "../../packages/api/src/shared/json-coerce";

export function readRow(value: unknown) {
  if (!isRecord(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("Expected a PostgreSQL result row");
  }

  return value;
}

export function readRequiredRow<Row extends object>(row: Row | undefined) {
  if (row === undefined) {
    throw new TypeError("Expected a PostgreSQL result row");
  }

  readRow(row);

  return row;
}

export function readRows(rows: unknown[]) {
  if (
    !Array.isArray(rows) ||
    rows.includes(undefined) ||
    !rows.every(isRecord) ||
    !rows.every((row) => Object.getPrototypeOf(row) === Object.prototype)
  ) {
    throw new TypeError("Expected PostgreSQL result rows");
  }

  return rows;
}

export function readColumn(row: unknown, column: string, ...fields: string[]) {
  let value = row;

  for (const key of [column, ...fields]) {
    const record = readRow(value);

    if (!Object.hasOwn(record, key) || record[key] === undefined) {
      throw new TypeError(`Missing PostgreSQL field ${key}`);
    }

    value = record[key];
  }

  return value;
}

export function readOptionalColumn(row: unknown, column: string) {
  return row === undefined ? undefined : readColumn(row, column);
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}

export function readText(value: unknown) {
  if (!isText(value)) {
    throw new TypeError("Expected text from PostgreSQL");
  }

  return value;
}

export function readRowId(value: unknown) {
  return readText(readColumn(value, "id"));
}

export function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

export function readInteger(value: unknown) {
  if (!isInteger(value)) {
    throw new TypeError("Expected a PostgreSQL integer");
  }

  return value;
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function readBoolean(value: unknown) {
  if (!isBoolean(value)) {
    throw new TypeError("Expected a PostgreSQL boolean");
  }

  return value;
}

export function readBlockingPids(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.includes(undefined) ||
    !value.every(isInteger)
  ) {
    throw new TypeError("Expected PostgreSQL blocking process IDs");
  }

  return value;
}

export function readStrings(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.includes(undefined) ||
    !value.every(isText)
  ) {
    throw new TypeError("Expected a PostgreSQL text array");
  }

  return value;
}
