import type { Client } from "pg";

import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { MONEY_TABLES, POLICIES } from "../issue-1140/occurrences-harness";
import { CLOSE_TABLES, flush, give } from "../issue-1148/support-cycle-harness";
import type {
  CycleScope,
  startedOrg,
} from "../issue-1148/support-cycle-harness";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import { behindTheGuards } from "../issue-1148/support-cycle-gifts";

export const INTEGRITY_MIGRATION =
  "20270357366931_al1150_field_account_integrity.sql";

export const INTEGRITY_TABLES = [
  "private.field_account_integrity_cases",
  "private.field_account_integrity_events",
  "private.field_account_integrity_checkpoints",
] as const;

async function asWorker(db: Client, call: string, values: readonly unknown[]) {
  await flush(db);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");
  await role(db, "service_role");
  const answer = await attempt(db, `SELECT ${call} AS r`, [...values]);

  if (!answer.ok) {
    throw new Error(`${call} failed: ${answer.code} ${answer.message}`);
  }

  await flush(db);
  const { r } = readRow(answer.rows[0]);

  return r === null ? null : readRow(r);
}

export async function check(db: Client, { entity, currency }: CycleScope) {
  const answer = await asWorker(
    db,
    "public.check_field_account_integrity(p_legal_entity_id => $1, p_currency => $2)",
    [entity, currency ?? "usd"],
  );

  if (answer === null || !Array.isArray(answer.opened)) {
    return answer;
  }

  return {
    ...answer,
    opened: answer.opened.map((one) => readText(readRow(one).cause)),
  };
}

export const repairDue = (
  db: Client,
  { entity, currency }: CycleScope,
  id: string,
) =>
  asWorker(
    db,
    `public.repair_due_field_account_integrity_case(
       p_legal_entity_id => $1, p_currency => $2, p_case_id => $3)`,
    [entity, currency ?? "usd", id],
  );

export const accountChecks = (db: Client) =>
  createFieldAccountOperationsService.forWorker(async (name, args) => {
    await flush(db);
    await db.query("SELECT set_config('app.current_tenant_id', '', true)");
    await role(db, "service_role");

    const given = Object.keys(args).map((one, at) => `${one} => $${at + 1}`);
    const call = `public.${name}(${given.join(", ")})`;
    const lists = name.startsWith("due_");

    const answer = await attempt(
      db,
      lists ? `SELECT * FROM ${call}` : `SELECT ${call} AS r`,
      Object.values(args),
    );

    await flush(db);

    if (!answer.ok) {
      return { data: null, error: { code: answer.code } };
    }

    return {
      data: lists ? answer.rows : readRow(answer.rows[0]).r,
      error: null,
    };
  });

export async function checkAndRepair(db: Client, scope: CycleScope) {
  const { repairable, ...answer } = readRow(await check(db, scope));
  const repairs: string[] = [];

  for (const id of Array.isArray(repairable) ? repairable : []) {
    const repair = readRow(await repairDue(db, scope, readText(id)));

    repairs.push(
      [repair.outcome, repair.reason, repair.code].filter(Boolean).join(" "),
    );
  }

  return { ...answer, repairs };
}

export async function dueChecks(db: Client, limit = 100) {
  await role(db, "service_role");

  const { rows } = await db.query(
    "SELECT legal_entity_id AS entity, currency FROM public.due_field_account_integrity_checks(p_limit => $1)",
    [limit],
  );

  await role(db, null);

  return readRows(rows).map(({ entity }) => readText(entity));
}

export async function checkpointOf(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT k.error_code AS error, k.checked_at IS NOT NULL AS checked, k.proved_at IS NOT NULL AS proved,
            k.close_number::int AS close, k.sums, k.more
       FROM private.field_account_integrity_checkpoints AS k WHERE k.tenant_id = $1`,
    [tenant],
  );

  return readRows(rows);
}

export async function setCheckpoint(db: Client, tenant: string, set: string) {
  await role(db, null);
  await db.query(
    `UPDATE private.field_account_integrity_checkpoints SET ${set} WHERE tenant_id = $1`,
    [tenant],
  );
}

export const dayLater = (db: Client, tenant: string) =>
  setCheckpoint(db, tenant, "proved_at = proved_at - interval '1 day'");

const listOf = async (db: Client, call: string, values: readonly unknown[]) => {
  await flush(db);

  const { rows } = await db.query(`SELECT to_jsonb(${call}) AS list`, [
    ...values,
  ]);

  return readRow(rows[0]).list;
};

export const containment = (db: Client, tenant: string, account: string) =>
  listOf(db, "private.field_account_containment($1, $2)", [tenant, account]);

export const objections = (
  db: Client,
  { tenant, entity, currency }: CycleScope,
) =>
  listOf(db, "private.field_account_integrity_objections($1, $2, $3)", [
    tenant,
    entity,
    currency ?? "usd",
  ]);

export async function refusingGifts<T>(db: Client, run: () => Promise<T>) {
  await flush(db);
  await db.query(
    "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT al1150_refused CHECK (kind <> 'gift') NOT VALID",
  );
  const result = await run();
  await flush(db);
  await db.query(
    "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT al1150_refused",
  );

  return result;
}

export async function caseIds(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT c.id FROM private.field_account_integrity_cases AS c
      WHERE c.tenant_id = $1 ORDER BY c.cause, c.subject, c.recurrence`,
    [tenant],
  );

  return rows.map(readRowId);
}

export async function casesOf(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT c.cause, c.subject, c.recurrence::int AS recurrence,
            to_jsonb(e.accounts) AS accounts, e.first_day::text AS day,
            (SELECT array_agg(concat_ws(' ', v.kind, array_to_string(v.codes, ','), v.error_code) ORDER BY v.number)
               FROM private.field_account_integrity_events AS v WHERE v.case_id = c.id) AS events
       FROM private.field_account_integrity_cases AS c
      CROSS JOIN LATERAL (
        SELECT l.* FROM private.field_account_integrity_events AS l
         WHERE l.case_id = c.id ORDER BY l.number DESC LIMIT 1) AS e
      WHERE c.tenant_id = $1 ORDER BY c.cause, c.subject, c.recurrence`,
    [tenant],
  );

  return readRows(rows);
}

export async function without<T>(
  db: Client,
  table: string,
  trigger: string,
  run: () => Promise<T>,
) {
  await flush(db);
  await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  const result = await run();
  await flush(db);
  await db.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);

  return result;
}

export async function unseen<T>(db: Client, run: () => Promise<T>) {
  await flush(db);
  await db.query("SET LOCAL session_replication_role = replica");
  const result = await run();
  await db.query("SET LOCAL session_replication_role = origin");

  return result;
}

async function postedAndProved(db: Client) {
  await flush(db);
  await flush(db);
}

export async function damage(
  db: Client,
  sql: string,
  values: readonly unknown[] = [],
) {
  await postedAndProved(db);
  await behindTheGuards(
    db,
    [...MONEY_TABLES, POLICIES, ...CLOSE_TABLES, ...INTEGRITY_TABLES],
    sql,
    [...values],
  );
}

export async function writtenBefore(db: Client, tenant: string) {
  await damage(
    db,
    "UPDATE private.field_account_occurrences SET written_in = '3' WHERE tenant_id = $1",
    [tenant],
  );
}

export async function forget(db: Client, gift: string) {
  for (const table of [...MONEY_TABLES].toReversed()) {
    await damage(db, `DELETE FROM ${table} WHERE posted_gift_id = $1`, [gift]);
  }
}

export async function missedGift(
  db: Client,
  { org, ana }: Awaited<ReturnType<typeof startedOrg>>,
  amount = 700,
  day = "2026-01-07",
) {
  return await unseen(db, () => give(db, org, ana.fund, amount, day));
}

export async function retry(db: Client, gift: string) {
  await flush(db);
  await role(db, "service_role");

  const { rows } = await db.query(
    "SELECT public.settle_due_field_account_gift($1) ->> 'outcome' AS outcome",
    [gift],
  );

  await flush(db);

  return readRow(rows[0]).outcome;
}

export async function occurrencesOf(db: Client, gift: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT o.kind, o.occurred_on::text AS day, a.id AS account, e.amount_minor::text AS minor
       FROM private.field_account_occurrences AS o
       JOIN private.field_account_entries AS e ON e.occurrence_id = o.id AND e.side = 'account'
       JOIN private.field_accounts AS a ON a.id = e.field_account_id
      WHERE o.posted_gift_id = $1 ORDER BY o.recorded_at, e.amount_minor DESC`,
    [gift],
  );

  return readRows(rows).map(
    ({ kind, day, account, minor }) =>
      `${readText(kind)} ${readText(day)} ${readText(account)} ${readText(minor)}`,
  );
}

export async function occurrenceOf(db: Client, gift: string) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT id FROM private.field_account_occurrences WHERE posted_gift_id = $1 AND kind = 'gift'",
    [gift],
  );

  return readRowId(rows[0]);
}
