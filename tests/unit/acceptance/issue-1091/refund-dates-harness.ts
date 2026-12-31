import { readFileSync } from "node:fs";

import type { Client } from "pg";

import { INTENTS } from "../issue-1041/accounting-effects-harness";
import { readRow } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { dayIn } from "./refunds-harness";

export const EARLY = dayIn(-3, 10);

export const PLAIN = "without_donor_restrictions";

export const sqlOf = (file: string) =>
  readFileSync(
    new URL(`../../../../supabase/migrations/${file}`, import.meta.url),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

export const datesOfOn = async (db: Client, gift: string) => {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT intent_content::jsonb -> 'dates' AS dates,
            intent_content::jsonb -> 'correction_rules' AS rules
       FROM ${INTENTS} WHERE posted_gift_id = $1 AND source_event = 'refund'`,
    [gift],
  );

  return readRow(rows[0]);
};
