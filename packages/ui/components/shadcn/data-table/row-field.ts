import { isNumeric, isText, isTruthValue } from "../../../lib/guards";

import type { RowData } from "./tanstack";

export type RowFieldValue =
  | string
  | number
  | boolean
  | Date
  | null
  | undefined
  | RowFieldValue[];

export function isRowFieldValue(value: unknown): value is RowFieldValue {
  if (
    value === null ||
    value === undefined ||
    isText(value) ||
    isNumeric(value) ||
    isTruthValue(value) ||
    value instanceof Date
  ) {
    return true;
  }

  return Array.isArray(value) && value.every(isRowFieldValue);
}

export function readRowField(source: RowData, field: string): RowFieldValue {
  const value: unknown = Object.getOwnPropertyDescriptor(source, field)?.value;

  return isRowFieldValue(value) ? value : undefined;
}

export function isFalsyRowFieldValue(value: RowFieldValue): boolean {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    value === 0 ||
    value === false ||
    Number.isNaN(value)
  );
}

export function rowFieldText(value: RowFieldValue): string {
  if (value === null || value === undefined) {
    return "";
  }

  return Array.isArray(value)
    ? value.map(rowFieldText).join(",")
    : String(value);
}
