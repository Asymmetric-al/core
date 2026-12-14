import type { EmailJsonObject, EmailJsonValue } from "../types";
import type {
  ListApiKeysResponseSuccess,
  ListDomainsResponseSuccess,
  Resend,
} from "resend";

export type JsonRecord = EmailJsonObject;

export type JsonInput = EmailJsonValue | undefined;

type ListReceivingAttachmentsSuccess = NonNullable<
  Awaited<
    ReturnType<Resend["emails"]["receiving"]["attachments"]["list"]>
  >["data"]
>;

export type RowsInput =
  | EmailJsonValue
  | ListAttachmentsInput
  | ListDomainsResponseSuccess
  | ListApiKeysResponseSuccess
  | null
  | undefined;

type ListAttachmentsInput = ListReceivingAttachmentsSuccess;

function isStringValue(value: JsonInput): value is string {
  return typeof value === "string";
}

function isNumberValue(value: JsonInput): value is number {
  return typeof value === "number";
}

function isBooleanValue(value: JsonInput): value is boolean {
  return typeof value === "boolean";
}

export function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRowsRecord(value: RowsInput): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: JsonInput): string | null {
  if (isStringValue(value)) {
    return value;
  }

  return null;
}

export function asIdString(value: JsonInput): string | null {
  if (isStringValue(value) && value.length > 0) {
    return value;
  }

  if (isNumberValue(value) && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

export function asNumber(value: JsonInput): number | null {
  if (isNumberValue(value) && Number.isFinite(value)) {
    return value;
  }

  if (isStringValue(value) && value.trim().length > 0) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return null;
}

export function asBoolean(value: JsonInput): boolean | null {
  return isBooleanValue(value) ? value : null;
}

export function extractRows(value: RowsInput): JsonRecord[] {
  if (Array.isArray(value)) {
    const rows: JsonRecord[] = [];

    for (const entry of value) {
      if (isJsonRecord(entry)) {
        rows.push(entry);
      }
    }

    return rows;
  }

  if (!isRowsRecord(value)) {
    return [];
  }

  const maybeData = value.data;

  if (Array.isArray(maybeData)) {
    const rows: JsonRecord[] = [];

    for (const entry of maybeData) {
      if (isJsonRecord(entry)) {
        rows.push(entry);
      }
    }

    return rows;
  }

  return [];
}
