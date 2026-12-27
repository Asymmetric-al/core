import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type pg from "pg";
import { expect } from "vitest";
import { z } from "zod";

import { readRowId } from "../../../fixtures/pg-results";
import type { PostgrestCaller } from "../issue-2671/postgrest-over-pg";
import { asCaller, person, role } from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";

export type Worker = PostgrestCaller & { worker: string };

export const taskSchema = z.object({
  id: z.string(),
  donor_id: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  status: z.string(),
  priority: z.string(),
  sort_key: z.number(),
  due_date: z.string().nullable(),
  completed_at: z.string().nullable(),
  row_version: z.number(),
});

const answerSchema = z.object({
  outcome: z.enum(["done", "changed", "not_found"]),
  task_id: z.string().optional(),
  row_version: z.number().optional(),
  task: z.looseObject(taskSchema.shape).nullable().optional(),
});

export type Command = {
  key?: string;
  operation: "create" | "update" | "delete";
  task?: string;
  version?: number;
  patch?: JsonObject;
  place?: { before_id: string | null; after_id: string | null };
};

export async function missionaryIn(db: pg.Client, side: Side): Promise<Worker> {
  const someone = await person(db, side, { link: true, worker: true });
  await role(db, null);

  const assignment = readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
         VALUES ($1, $2, 'missionary', true) RETURNING id`,
        [someone.user, side.tenant],
      )
    ).rows[0],
  );

  if (!someone.worker) {
    throw new TypeError("The fixture made no worker record");
  }

  return {
    user: someone.user,
    tenant: side.tenant,
    assignment,
    worker: someone.worker,
  };
}

export async function alsoServesIn(
  db: pg.Client,
  { user }: Worker,
  side: Side,
): Promise<Worker> {
  await role(db, null);

  const id = async (sql: string, values: unknown[]) =>
    readRowId((await db.query(sql, values)).rows[0]);

  const party = await id(
    "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Second home') RETURNING id",
    [side.tenant],
  );

  await db.query(
    `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
     VALUES ($1, $2, $3, 'account_claim')`,
    [side.tenant, user, party],
  );

  return {
    user,
    tenant: side.tenant,
    worker: await id(
      `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id, profile_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [side.tenant, side.entity, party, user],
    ),
    assignment: await id(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
       VALUES ($1, $2, 'missionary', true) RETURNING id`,
      [user, side.tenant],
    ),
  };
}

export async function partnerOf(db: pg.Client, owner: Worker, name: string) {
  await role(db, null);

  return readRowId(
    (
      await db.query(
        `INSERT INTO public.donors (tenant_id, party_id, name, email, ministry_assignment_id, giving_preferences)
         VALUES ($1, public.donor_party_for_insert($1, NULL, $2, NULL), $2, $3, $4, '{"defaultAnonymousToRecipient": false}')
         RETURNING id`,
        [
          owner.tenant,
          name,
          `${randomUUID()}@task-commands.test`,
          owner.worker,
        ],
      )
    ).rows[0],
  );
}

export async function sendCommand(
  db: pg.Client,
  who: PostgrestCaller,
  sent: Command,
) {
  return await asCaller(
    db,
    who,
    `SELECT public.missionary_task_command(
       p_tenant_id => $1, p_command_id => $2, p_operation => $3, p_task_id => $4,
       p_expected_version => $5, p_patch => $6::jsonb, p_place => $7::jsonb) AS answer`,
    [
      who.tenant,
      sent.key ?? randomUUID(),
      sent.operation,
      sent.task ?? null,
      sent.version ?? null,
      JSON.stringify(sent.patch ?? {}),
      sent.place ? JSON.stringify(sent.place) : null,
    ],
  );
}

export function answerOf(attempt: Awaited<ReturnType<typeof sendCommand>>) {
  expect(attempt.ok, `${attempt.code} ${attempt.message}`).toBe(true);

  return answerSchema.parse(attempt.rows[0]?.answer);
}

export async function command(
  db: pg.Client,
  who: PostgrestCaller,
  sent: Command,
) {
  return answerOf(await sendCommand(db, who, sent));
}

export const NEW_TASK = {
  title: "Call Ana",
  description: "Ask about the visit",
  task_type: "call",
  status: "not_started",
  priority: "none",
};

export async function newTask(
  db: pg.Client,
  who: PostgrestCaller,
  patch: JsonObject = {},
) {
  const answer = await command(db, who, {
    operation: "create",
    patch: { ...NEW_TASK, ...patch },
  });

  expect(answer.outcome).toBe("done");

  return z.string().parse(answer.task_id);
}

export async function storedTasks(db: pg.Client, tenant: string) {
  await role(db, null);

  return z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        status: z.string(),
        donor_id: z.string().nullable(),
        missionary_id: z.string().nullable(),
        ministry_assignment_id: z.string().nullable(),
        row_version: z.number(),
        meaning_revision: z.number(),
        hidden: z.boolean(),
        completed: z.boolean(),
      }),
    )
    .parse(
      (
        await db.query(
          `SELECT id, title, status, donor_id, missionary_id, ministry_assignment_id, row_version,
                  meaning_revision, deleted_at IS NOT NULL AS hidden, completed_at IS NOT NULL AS completed
             FROM public.missionary_tasks WHERE tenant_id = $1 ORDER BY created_at, id`,
          [tenant],
        )
      ).rows,
    );
}

export async function receipts(db: pg.Client, tenant: string) {
  await role(db, null);

  return z
    .array(
      z.object({
        action: z.string(),
        actor_user_id: z.string(),
        resource_id: z.string(),
        idempotency_key: z.string(),
        command_payload: z.record(z.string(), z.unknown()),
        result_summary: z.record(z.string(), z.unknown()),
        whole: z.string(),
      }),
    )
    .parse(
      (
        await db.query(
          `SELECT action, actor_user_id, resource_id, idempotency_key, command_payload, result_summary,
                  to_jsonb(l)::text AS whole
             FROM public.crm_command_logs AS l
            WHERE tenant_id = $1 AND resource_type = 'missionary_task'
            ORDER BY created_at, id`,
          [tenant],
        )
      ).rows,
    );
}
