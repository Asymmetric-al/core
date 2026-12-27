import type { Client } from "pg";

import { readColumn, readText } from "../../../fixtures/pg-results";

const OFFSET_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?[+-]\d{2}:\d{2}(?::\d{2})?$/;

export async function jsonInstant(db: Client, utc: string) {
  const { rows } = await db.query(
    "SELECT pg_catalog.to_jsonb($1::timestamptz) AS instant",
    [utc],
  );

  const rendered = readText(readColumn(rows[0], "instant"));

  if (
    !OFFSET_INSTANT.test(rendered) ||
    Date.parse(rendered) !== Date.parse(utc)
  ) {
    throw new Error(`${rendered} is not the instant ${utc} with its offset`);
  }

  return rendered;
}
