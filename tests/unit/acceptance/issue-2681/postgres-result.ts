import type { QueryResult } from "pg";
import type { ReceiptReissueDue, Tables } from "@asym/database/types";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

export function readRow(value: unknown) {
  if (!isRecord(value)) {
    throw new TypeError("Expected a PostgreSQL result row");
  }

  return value;
}

export function readRows(rows: unknown[]) {
  if (!rows.every(isRecord)) {
    throw new TypeError("Expected PostgreSQL result rows");
  }

  return rows;
}

export function readQueryRows(result: QueryResult | QueryResult[]) {
  if (Array.isArray(result)) {
    return result.flatMap((statement) => readRows(statement.rows));
  }

  return readRows(result.rows);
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
  return readText(readRow(value).id);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

export function readInteger(value: unknown) {
  if (!isInteger(value)) {
    throw new TypeError("Expected a PostgreSQL integer");
  }

  return value;
}

export function readCommand(value: unknown) {
  const { r } = readRow(value);

  if (!isRecord(r)) {
    throw new TypeError("Expected an object in the command result column r");
  }

  return r;
}

type StagedGift = Pick<
  Tables<"staged_gifts">,
  | "id"
  | "donor_id"
  | "status"
  | "donor_match_status"
  | "review_reason"
  | "legal_entity_id"
>;

function isStagedGift(value: unknown): value is StagedGift {
  return (
    isRecord(value) &&
    isText(value.id) &&
    (value.donor_id === null || isText(value.donor_id)) &&
    isText(value.status) &&
    isText(value.donor_match_status) &&
    (value.review_reason === null || isText(value.review_reason)) &&
    (value.legal_entity_id === null || isText(value.legal_entity_id))
  );
}

export function readStagedGift(value: unknown) {
  if (!isStagedGift(value)) {
    throw new TypeError(
      "Expected a staged gift with matching and review fields",
    );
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

function isDueReceipt(value: unknown): value is ReceiptReissueDue {
  return (
    isRecord(value) &&
    isText(value.tenant_id) &&
    isText(value.staged_gift_id) &&
    isText(value.facts_id)
  );
}

export function readDueReceipts(value: unknown) {
  if (!Array.isArray(value) || !value.every(isDueReceipt)) {
    throw new TypeError("Expected receipt reissue targets");
  }

  return value;
}

export function readBlockingPids(value: unknown) {
  if (!Array.isArray(value) || !value.every(isInteger)) {
    throw new TypeError("Expected PostgreSQL blocking process IDs");
  }

  return value;
}

type PostedLine = Pick<Tables<"posted_gift_lines">, "id" | "line_number">;

function isPostedLine(value: unknown): value is PostedLine {
  return isRecord(value) && isText(value.id) && isInteger(value.line_number);
}

export function readPostedLines(rows: unknown[]) {
  if (!rows.every(isPostedLine)) {
    throw new TypeError("Expected posted line IDs and line numbers");
  }

  return rows;
}

function isDeferredOutcome(value: unknown): value is { outcome: string } {
  return isRecord(value) && isText(value.outcome);
}

export function readDeferredOutcome(value: unknown) {
  if (!isDeferredOutcome(value)) {
    throw new TypeError("Expected a deferred event outcome");
  }

  return value;
}
