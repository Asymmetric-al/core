import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { accountId, component, readAll } from "../issue-1080/settlement-kit";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import { givingKit } from "../issue-3702/openings-harness";

type PostGift = ReturnType<typeof givingKit>["posted"];

type Gift = Awaited<ReturnType<PostGift>>;

export const dayIn = (offset: number, day: number) =>
  `${month(offset).slice(0, 8)}${String(day).padStart(2, "0")}`;

export const noonOf = (date: string) => `${date}T12:00:00Z`;

export async function pageOf(db: Client, gift: string) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT donation_id AS id FROM public.posted_gifts WHERE id = $1",
    [gift],
  );

  return readText(readRow(rows[0]).id);
}

export const giftOn = async (
  db: Client,
  org: Books,
  date: string,
  lines: Parameters<PostGift>[2] = [{ amount: 10_000 }],
): Promise<Gift> => await givingKit(db).posted(org, noonOf(date), lines);

export async function disputedInParts(db: Client, org: Books, gift: Gift) {
  const giving = givingKit(db);

  const tell = (status: string, cents: number, date: string, id?: string) =>
    giving.dispute(org, gift.stage, {
      status,
      cents,
      at: noonOf(date),
      created: noonOf(date),
      id,
    });

  const other = await tell("needs_response", 4000, "2026-11-06");
  const lost = await tell("lost", 8000, "2026-11-14");

  return {
    dispute: lost.id,
    loseMore: () => tell("prevented", 4000, "2026-12-10", other.id),
  };
}

export async function refunded(
  db: Client,
  org: Books,
  { stage }: Pick<Gift, "stage">,
  cents: number,
  date: string,
  id?: string,
) {
  const told = await givingKit(db).refund(org, stage, {
    status: "succeeded",
    cents,
    at: noonOf(date),
    created: noonOf(date),
    id,
  });

  return told.id;
}

export async function refundFailed(
  db: Client,
  org: Books,
  { stage }: Pick<Gift, "stage">,
  cents: number,
  date: string,
  id: string,
) {
  await givingKit(db).refund(org, stage, {
    status: "failed",
    cents,
    at: noonOf(date),
    created: noonOf(date),
    id,
  });
}

async function linesOf(db: Client, gift: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT l.id, l.fund_id, t.terms_key FROM public.posted_gift_lines AS l
          CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
          WHERE l.posted_gift_id = $1 ORDER BY l.line_number`,
        [gift],
      )
    ).rows,
  ).map(({ id, terms_key }) => ({ id: readText(id), key: terms_key }));
}

async function withoutApprovals(db: Client, org: Books) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT 1 FROM public.contribution_approval_policies WHERE tenant_id = $1 AND ownership_mode = 'no_approval_required'",
    [org.tenant],
  );

  if (rows.length) {
    return;
  }

  const answer = await asCaller(
    db,
    org.admin,
    "SELECT public.set_contribution_approval_policy('no_approval_required', '{}', '{}', 'Reviewed', true) AS r",
    [],
  );

  if (!answer.ok) {
    throw new Error(`${answer.code} ${answer.message}`);
  }
}

async function correct(
  db: Client,
  org: Books,
  gift: string,
  action: string,
  proposal: JsonObject,
  reason = "The donor told us",
) {
  await withoutApprovals(db, org);
  await role(db, null);

  const { rows } = await db.query(
    "SELECT revision::int AS revision FROM private.posted_gift_revision_state WHERE posted_gift_id = $1",
    [gift],
  );

  const answer = await asCaller(
    db,
    org.finance,
    "SELECT public.correct_posted_gift($1, $2, $3, $4, $5, $6, true) AS r",
    [
      gift,
      readInteger(readRow(rows[0]).revision),
      randomUUID(),
      action,
      proposal,
      reason,
    ],
  );

  if (!answer.ok) {
    throw new Error(`${answer.code} ${answer.message}`);
  }

  const applied = readRow(answer.rows[0]?.r);

  if (applied.status !== "applied") {
    throw new Error(`Expected a correction: ${JSON.stringify(applied)}`);
  }

  return readText(applied.id);
}

export async function movedTo(
  db: Client,
  org: Books,
  gift: string,
  fund: string,
  line = 1,
) {
  const lines = await linesOf(db, gift);

  return await correct(db, org, gift, "fund_correction", {
    fundId: fund,
    lineId: readText(lines[line - 1]?.id),
  });
}

export const toAmount = async (
  db: Client,
  org: Books,
  gift: string,
  cents: number,
) => await correct(db, org, gift, "amount_correction", { amountCents: cents });

export async function correctedAt(db: Client, correction: string, at: string) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  for (const [table, changes, own] of [
    ["posted_gift_successors", "created_at = $2", "id::text = $1"],
    [
      "posted_gift_entries",
      "created_at = $2, effective_at = $2",
      "split_part(source_key, ':', 1) = $1",
    ],
  ]) {
    await db.query(`ALTER TABLE public.${table} DISABLE TRIGGER USER`);
    await db.query(`UPDATE public.${table} SET ${changes} WHERE ${own}`, [
      correction,
      at,
    ]);
    await db.query(`ALTER TABLE public.${table} ENABLE TRIGGER USER`);
  }
}

export const secondsOn = (date: string, later = 0) =>
  Date.parse(noonOf(date)) / 1000 + later;

const chargeOn = (
  date: string,
  amount: number,
  fee: number,
  over: Partial<ComponentFacts> = {},
  later = 0,
) =>
  component({
    amount,
    fee,
    created: secondsOn(date, later),
    available_on: secondsOn(date, later),
    status: "available",
    ...over,
  });

export const chargeOf = (
  { stage }: Pick<Gift, "stage">,
  date: string,
  amount: number,
  fee: number,
  later = 0,
) => chargeOn(date, amount, fee, { payment_intent: stage.pi }, later);

export const refundOf = (
  { stage }: Pick<Gift, "stage">,
  refund: string,
  date: string,
  amount: number,
  failed = false,
) =>
  chargeOn(date, failed ? amount : -amount, 0, {
    type: failed ? "refund_failure" : "refund",
    reporting_category: failed ? "refund_failure" : "refund",
    source_id: refund,
    source_kind: "refund",
    payment_intent: stage.pi,
  });

export const disputeMoved = (
  { stage }: Pick<Gift, "stage">,
  dispute: string,
  date: string,
  amount: number,
  { fee = 0, back = false }: { fee?: number; back?: boolean } = {},
) =>
  chargeOn(date, back ? amount : -amount, fee, {
    type: "adjustment",
    reporting_category: back ? "dispute_reversal" : "dispute",
    source_id: dispute,
    source_kind: "dispute",
    payment_intent: stage.pi,
  });

export function processorFor(db: Client, org: Books) {
  const components = new Map<string, ComponentFacts>();

  async function read() {
    await role(db, null);
    await db.query(
      `UPDATE private.settlement_accounts
          SET complete_until = NULL, payouts_complete_until = NULL
        WHERE tenant_id = $1 AND provider_account_id = $2`,
      [org.tenant, org.account],
    );

    const { answer } = await readAll(
      db,
      await accountId(db, org.account),
      org.account,
      {
        components: [...components.values()],
        payouts: [],
      },
    );

    if (answer.outcome !== "kept") {
      throw new Error(
        `Expected the pass to be kept: ${JSON.stringify(answer)}`,
      );
    }

    await role(db, null);
  }

  async function counts(...moved: ComponentFacts[]) {
    for (const one of moved) {
      components.set(one.id, one);
    }

    await read();
  }

  return { counts };
}

export async function behindTheGuards(
  db: Client,
  tables: string[],
  sql: string,
  values: unknown[] = [],
) {
  await role(db, null);
  await db.query("SET LOCAL session_replication_role = 'replica'");

  const { rows } = await db.query(
    `SELECT t.tgrelid::regclass::text AS held_by, quote_ident(t.tgname) AS guard
       FROM pg_trigger AS t
      WHERE NOT t.tgisinternal AND t.tgenabled = 'A'
        AND t.tgrelid = ANY($1::regclass[])`,
    [tables],
  );

  const guards = readRows(rows).map((one) => ({
    table: readText(one.held_by),
    guard: readText(one.guard),
  }));

  for (const { table, guard } of guards) {
    await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${guard}`);
  }

  await db.query(sql, values);

  for (const { table, guard } of guards) {
    await db.query(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${guard}`);
  }

  await db.query("SET LOCAL session_replication_role = 'origin'");
}

export async function emptied(db: Client, tables: string[]) {
  for (const table of tables) {
    await db.query(`ALTER TABLE ${table} SET (autovacuum_enabled = off)`);
  }

  const guarded = await db.query(`
    SELECT DISTINCT tgrelid::regclass::text AS name FROM pg_trigger
     WHERE tgenabled = 'A' AND NOT tgisinternal`);

  await db.query("BEGIN");
  await behindTheGuards(
    db,
    readRows(guarded.rows).map((table) => readText(table.name)),
    `TRUNCATE ${tables.join(", ")} CASCADE`,
  );
  await db.query(
    "DELETE FROM pg_statistic WHERE starelid = ANY ($1::regclass[])",
    [tables],
  );
  await db.query("COMMIT");
}
