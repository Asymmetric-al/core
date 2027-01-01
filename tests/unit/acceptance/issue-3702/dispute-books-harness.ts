import type { Client } from "pg";

import { INTENTS } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import { noonOf, refundReview } from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES as ENTRY_LINES } from "./accounting-entries-harness";
import { givingKit } from "./openings-harness";

export const DISPUTES_MIGRATION = "20270357366844_al3702_disputes.sql";

export const RECEIVABLE = "processor_dispute_receivable";

export type DisputeStatus =
  | "needs_response"
  | "won"
  | "lost"
  | "prevented"
  | "under_review";

export async function disputeTold(
  db: Client,
  org: Books,
  { stage }: { stage: Pick<Gift["stage"], "pi"> },
  told: { status: DisputeStatus; cents: number; on: string; id?: string },
) {
  const { status, cents, on, id } = told;

  const heard = await givingKit(db).dispute(org, stage, {
    status,
    cents,
    at: noonOf(on),
    created: noonOf(on),
    id,
  });

  if (heard.outcome !== "applied") {
    throw new Error("Expected a dispute");
  }

  return heard.id;
}

export async function paymentOf(db: Client, gift: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT d.stripe_payment_intent_id AS pi FROM public.donations AS d
       JOIN public.posted_gifts AS g ON g.donation_id = d.id WHERE g.id = $1`,
    [gift],
  );

  return readText(readRow(rows[0]).pi);
}

const CENTS = "COALESCE(l.credit_amount, -l.debit_amount)";

export async function stepsBooked(db: Client, gift: string) {
  await role(db, null);

  const rows = readRows(
    (
      await db.query(
        `SELECT i.source_event AS event, e.entry_date::text AS date,
                jsonb_agg(jsonb_build_array(
                  l.account_role, l.fund_id, ${CENTS}, l.donor_restriction)
                  ORDER BY l.ordinal) AS lines
           FROM ${INTENTS} AS i
           JOIN ${ENTRIES} AS e ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
           JOIN ${ENTRY_LINES} AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
          WHERE i.posted_gift_id = $1 AND i.source_event LIKE 'dispute%'
          GROUP BY i.id, i.source_event, i.source_revision, e.entry_date
          ORDER BY i.source_revision, i.id`,
        [gift],
      )
    ).rows,
  );

  return rows.map(({ event, date, lines }) => ({
    event: readText(event),
    date: readText(date),
    lines: Array.isArray(lines) ? lines : [],
  }));
}

export async function balancesOf(db: Client, org: Pick<Books, "tenant">) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT l.account_role, l.fund_id, sum(${CENTS})::int AS cents, l.donor_restriction
           FROM ${ENTRY_LINES} AS l
          WHERE l.tenant_id = $1
          GROUP BY l.account_role, l.fund_id, l.donor_restriction
         HAVING sum(${CENTS}) <> 0
          ORDER BY l.account_role, sum(${CENTS}), l.fund_id`,
        [org.tenant],
      )
    ).rows,
  ).map((row) => [
    readText(row.account_role),
    row.fund_id,
    row.cents,
    row.donor_restriction,
  ]);
}

export const owedByTheProvider = async (
  db: Client,
  org: Pick<Books, "tenant">,
) => (await balancesOf(db, org)).filter(([account]) => account === RECEIVABLE);

export async function disputeNamed(db: Client, reference: string) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT id FROM public.gift_disputes WHERE dispute_id = $1",
    [reference],
  );

  return readText(readRow(rows[0]).id);
}

export const disputesIn = async (db: Client, org: Books) =>
  listOf((await refundReview(db, org)).refunds).map(
    ({ event, state, reason, amount, dispute }) => [
      event,
      state,
      reason,
      amount,
      readRow(dispute).disputed,
      readRow(dispute).above_the_gift,
    ],
  );
