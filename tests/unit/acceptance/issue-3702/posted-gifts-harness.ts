import { readFileSync } from "node:fs";

import type { Client } from "pg";

import type { JsonObject } from "@asym/database/types";

import { effectsKit } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  release,
  releasing,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";

export const POSTING_MIGRATION =
  "20270357359000_al3702_post_released_gifts.sql";

export const OPENINGS_MIGRATION = "20270357370000_al3702_openings.sql";

const MIGRATIONS = new URL("../../../../supabase/migrations/", import.meta.url);

export const sqlOf = (name: string) =>
  readFileSync(new URL(name, MIGRATIONS), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

export const CONDITIONAL = { condition: "conditional" };

export const AGENT = { held_as: "agent" };

export const given = async (db: Client, terms: JsonObject) => {
  await effectsKit(db).setting("terms", terms);
};

export async function released(
  db: Client,
  org: Books,
  extra: JsonObject = {},
  periodStart: string | null = null,
) {
  const answer = await release(
    db,
    org,
    releasing(org, await reviewOf(db, org, periodStart), extra),
  );

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error(`Expected a release: ${JSON.stringify(answer)}`);
  }

  await settle(db);

  return readText(answer.release_id);
}

export async function postedFor(db: Client, gift: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT e.id, e.origin, e.entry_kind AS kind, e.entry_date::text AS date, e.amount::int AS amount,
                e.reason, e.posted_by AS person
           FROM private.accounting_entries AS e
           JOIN private.accounting_posting_intents AS i
             ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
          WHERE i.posted_gift_id = $1`,
        [gift],
      )
    ).rows,
  );
}

export async function linesFor(db: Client, gift: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT l.account_role, l.fund_id, l.debit_amount::int AS debit, l.credit_amount::int AS credit,
                l.donor_restriction
           FROM private.accounting_entries AS e
           JOIN private.accounting_posting_intents AS i
             ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
           JOIN private.accounting_entry_lines AS l
             ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
          WHERE i.posted_gift_id = $1
          ORDER BY e.id, l.ordinal`,
        [gift],
      )
    ).rows,
  ).map((line) => [
    readText(line.account_role),
    line.fund_id,
    line.debit === null ? "credit" : "debit",
    line.debit ?? line.credit,
    line.donor_restriction,
  ]);
}

export async function countsOf(db: Client, tenant: string) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        `SELECT (SELECT count(*)::int FROM private.accounting_releases WHERE tenant_id = $1) AS releases,
                (SELECT count(*)::int FROM private.accounting_posting_intents WHERE tenant_id = $1) AS intents,
                (SELECT count(*)::int FROM private.accounting_entries WHERE tenant_id = $1) AS entries`,
        [tenant],
      )
    ).rows[0],
  );
}
