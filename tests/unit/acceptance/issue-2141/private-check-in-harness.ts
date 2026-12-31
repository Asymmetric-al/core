import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { z } from "zod";

import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { createProviderSession } from "../shared/provider-session";

export type WithWriters = (
  run: (one: Client, two: Client, writer: Staff) => Promise<void>,
) => Promise<void>;

export const OFFERED =
  "select public.check_ins_offered(p_tenant_id => $1) as r";

export const READ = "select public.read_check_in_draft(p_tenant_id => $1) as r";

export const SAVE =
  "select public.save_check_in_draft(p_tenant_id => $1, p_body => $2, p_expected_revision => $3, p_operation_id => $4) as r";

export const DELETE_EXPIRED =
  "select public.delete_expired_check_in_drafts() as r";

export const TABLE = "private.check_in_drafts";
export const OPERATIONS = "private.check_in_draft_operations";

export const DAYS = 90;

const answerSchema = z.strictObject({
  outcome: z.enum(["offered", "ready", "saved", "conflict", "not_offered"]),
  days: z.number().optional(),
  read_only: z.literal(true).optional(),
  revision: z.uuid().optional(),
  blank_revision: z.uuid().optional(),
  operation_id: z.uuid().nullable().optional(),
  draft: z
    .strictObject({
      body: z.string().min(1),
      revision: z.uuid(),
      saved_at: z.string(),
      kept_until: z.string(),
    })
    .nullish(),
});

export async function setPeriod(db: Client, days: number | null) {
  await role(db, null);
  await db.query("delete from private.check_in_draft_period");

  if (days !== null) {
    await db.query(
      "insert into private.check_in_draft_period (days) values ($1)",
      [days],
    );
  }
}

async function call(db: Client, who: Staff, sql: string, values: unknown[]) {
  const answer = await asCaller(db, who, sql, values);

  return answer.ok
    ? answer.rows[0]?.r
    : { code: answer.code, message: answer.message };
}

export const offered = async (db: Client, who: Staff, tenant = who.tenant) =>
  await call(db, who, OFFERED, [tenant]);

export const refusedRead = async (
  db: Client,
  who: Staff,
  tenant = who.tenant,
) => await call(db, who, READ, [tenant]);

export const refusedSave = async (
  db: Client,
  who: Staff,
  body: string | null,
  expected: string | null,
  tenant = who.tenant,
  operation: string | null = randomUUID(),
) => await call(db, who, SAVE, [tenant, body, expected, operation]);

export const read = async (db: Client, who: Staff) =>
  answerSchema.parse(await refusedRead(db, who));

export async function openReadOnly(db: Client, who: Staff) {
  const session = await createProviderSession(db, who.user);
  await db.query("BEGIN READ ONLY");

  try {
    await role(db, "authenticated");
    await db.query(
      `select set_config('request.jwt.claims', $1, true),
              set_config('request.headers', $2, true)`,
      [
        JSON.stringify({
          sub: who.user,
          role: "authenticated",
          session_id: session,
        }),
        JSON.stringify({
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        }),
      ],
    );
    const result = await db.query<{ r: unknown }>(READ, [who.tenant]);

    return answerSchema.parse(result.rows[0]?.r);
  } finally {
    await db.query("ROLLBACK");
  }
}

export const save = async (
  db: Client,
  who: Staff,
  body: string,
  expected: string | null,
  operation: string = randomUUID(),
) =>
  answerSchema.parse(
    await refusedSave(db, who, body, expected, who.tenant, operation),
  );

export async function reserve(
  db: Client,
  who: Staff,
  operation: string = randomUUID(),
) {
  const ready = await save(db, who, "", null, operation);
  assert.equal(ready.outcome, "ready");
  assert.ok(ready.revision);
  assert.deepEqual(ready, { outcome: "ready", revision: ready.revision });

  return ready.revision;
}

export async function first(
  db: Client,
  who: Staff,
  body: string,
  operation: string = randomUUID(),
) {
  const { draft, outcome } = await save(
    db,
    who,
    body,
    await reserve(db, who),
    operation,
  );

  assert.equal(outcome, "saved");
  assert.ok(draft);

  return draft;
}

export async function stored(db: Client, who: Staff) {
  await role(db, null);

  const result = await db.query<{
    body: string;
    revision: string;
    operation_id: string;
    expected_revision: string | null;
    saved_at: Date;
    kept_until: Date;
  }>(
    `select body, revision, operation_id, expected_revision, saved_at, kept_until
       from ${TABLE} where tenant_id = $1 and user_id = $2`,
    [who.tenant, who.user],
  );

  const row = result.rows[0];
  assert.ok(row);

  return row;
}

export async function rows(db: Client, tenant: string) {
  await role(db, null);

  const { rows: found } = await db.query<{ user_id: string; body: string }>(
    `select user_id, body from ${TABLE} where tenant_id = $1 order by body`,
    [tenant],
  );

  return found;
}

export async function age(db: Client, who: Staff, interval: string) {
  await role(db, null);
  await db.query(
    `update ${TABLE}
        set saved_at = saved_at - $3::interval,
            kept_until = kept_until - $3::interval
      where tenant_id = $1 and user_id = $2`,
    [who.tenant, who.user, interval],
  );
  await db.query(
    `update ${OPERATIONS} set expires_at = expires_at - $3::interval
      where tenant_id = $1 and user_id = $2`,
    [who.tenant, who.user, interval],
  );
}
