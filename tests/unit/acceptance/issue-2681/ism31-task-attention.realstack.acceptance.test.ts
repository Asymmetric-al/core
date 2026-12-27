import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  claimEvent,
  inTx,
  role,
  secondEntityBinding,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { readRow, readText } from "./postgres-result";
import { listContributionNeedsAttention } from "../../../../packages/api/src/admin/mission-control-tasks/store";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const db = new Client({ connectionString: ADMIN_URL });

const migration = "20270311030000_al3339_ism31_task_attention.sql";

function migrationBody(file: string) {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");
  const body = /^BEGIN;\s*([\s\S]+)\nCOMMIT;\s*$/m.exec(sql)?.[1];

  if (!body) {
    throw new Error(`Missing migration transaction in ${file}`);
  }

  return body;
}

const DISCONNECTED =
  "A payment account was disconnected. Core cannot accept new gifts through that account. The provider may still charge donors for monthly gifts outside Core. Review payment settings.";

const RESTRICTED =
  "The provider restricted a payment account. Core cannot accept new gifts through that account. Payments, refunds and disputes are still recorded. Review payment settings.";

const LEAKED_SOURCE_DETAIL =
  /acct_|evt_|binding version|according to the provider/;

async function read(who: Staff) {
  const sessionClient = createClient<Database>("http://127.0.0.1", "fixture", {
    accessToken: async () => null,
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);

        if (
          url.searchParams.get("issue_type") === "eq.receipt_answer_missing"
        ) {
          return Response.json([]);
        }

        const result = await asCaller(
          db,
          who,
          `select id, task_id, issue_type, urgency, status, summary, dedupe_key,
             first_seen_at::text, last_seen_at::text, details
           from public.mission_control_attention_items
          where tenant_id=$1 and status='open' and issue_type not in ('crm_post_failed')
          order by urgency, last_seen_at desc limit 101`,
          [who.tenant],
        );

        expect(result.ok, result.message).toBe(true);
        expect(JSON.stringify(result.rows)).not.toMatch(LEAKED_SOURCE_DETAIL);

        return Response.json(result.rows);
      },
    },
  });

  const answer = await listContributionNeedsAttention({
    sessionClient,
    tenantId: who.tenant,
  });

  return answer.items;
}

function accountSnapshot(side: Side, card: "active" | "inactive") {
  return {
    id: side.account,
    livemode: false,
    closed: false,
    dashboard: "full",
    card_payments_status: card,
    metadata: { asym_onboarding_intent: null },
  };
}

async function storeAccountEvent(side: Side, type: string) {
  const id = `evt_${randomUUID().replaceAll("-", "")}`;

  const payload = {
    id,
    object: "v2.core.event",
    type,
    created: new Date().toISOString(),
    livemode: false,
    related_object: {
      id: side.account,
      type: "v2.core.account",
      url: `/v2/core/accounts/${side.account}`,
    },
  };

  const raw = JSON.stringify(payload);

  await role(db, null);
  await db.query("select set_config('app.current_tenant_id','',true)");
  await role(db, "service_role");

  const stored = await db.query(
    `insert into public.stripe_connect_events
       (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at, payload_sha256, raw_payload)
     values ($1,$2,$3,false,$4,$5,$6,$7::jsonb) returning id`,
    [
      side.tenant,
      id,
      type,
      side.account,
      payload.created,
      createHash("sha256").update(raw).digest("hex"),
      raw,
    ],
  );

  await role(db, null);

  const eventId = readText(readRow(stored.rows[0]).id);

  await expect(claimEvent(db, eventId)).resolves.toMatchObject({
    outcome: "claimed",
  });

  return eventId;
}

async function accountEvent(side: Side, card: "active" | "inactive" | null) {
  const eventId = await storeAccountEvent(
    side,
    card === null
      ? "v2.core.account.closed"
      : "v2.core.account[configuration.merchant].capability_status_updated",
  );

  const snapshot =
    card === null ? null : JSON.stringify(accountSnapshot(side, card));

  await role(db, "service_role");

  const applied = await db.query(
    "select public.apply_account_event($1, 1, $2::jsonb) as r",
    [eventId, snapshot],
  );

  await role(db, null);

  return readRow(readRow(applied.rows[0]).r);
}

async function taskOf(side: Side, issueType: string) {
  const task = await db.query(
    "select id from public.mission_control_tasks where tenant_id=$1 and issue_type=$2",
    [side.tenant, issueType],
  );

  return readText(readRow(task.rows[0]).id);
}

async function taskStatus(task: string) {
  await role(db, null);

  const row = await db.query(
    "select status from public.mission_control_tasks where id=$1",
    [task],
  );

  return readRow(row.rows[0]).status;
}

describe.skipIf(!ADMIN_URL)(
  "AL-3339 ISM-31 payment account tasks in Needs Attention (real stack)",
  () => {
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("shows a restricted account only to the tenant's payment account managers and drops it, task untouched, when charges are enabled again", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const adminA = await staff(db, A, "admin");
        const financeA = await staff(db, A, "finance");
        const adminB = await staff(db, B, "admin");

        await expect(accountEvent(A, "inactive")).resolves.toMatchObject({
          status: "restricted",
        });

        const task = await taskOf(A, "payment_account_restricted");

        await expect(read(adminA)).resolves.toEqual([
          expect.objectContaining({
            taskId: task,
            issueType: "payment_account_restricted",
            issueLabel: "Payment account restricted",
            urgency: "high",
            summary: RESTRICTED,
            destination: "payment_settings",
            contributionId: null,
          }),
        ]);
        await expect(read(financeA)).resolves.toEqual([]);
        await expect(read(adminB)).resolves.toEqual([]);

        await expect(accountEvent(A, "active")).resolves.toMatchObject({
          status: "active",
        });
        await expect(read(adminA)).resolves.toEqual([]);
        await expect(taskStatus(task)).resolves.toBe("open");
      }));

    it("shows only the current restriction for each binding, even when the current item is dismissed or the task closes", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const other = await secondEntityBinding(db, A);

        const separate = await accountEvent(
          { ...A, ...other, entity: A.otherEntity },
          "inactive",
        );

        const first = await accountEvent(A, "inactive");
        await accountEvent(A, "active");
        const second = await accountEvent(A, "inactive");

        expect(second.task_id).not.toBe(first.task_id);
        await expect(read(admin)).resolves.toEqual([
          expect.objectContaining({ taskId: second.task_id }),
          expect.objectContaining({ taskId: separate.task_id }),
        ]);

        await db.query(
          "update public.mission_control_attention_items set status='dismissed', dismissed_at=now() where task_id=$1",
          [second.task_id],
        );
        await db.query(
          "update public.mission_control_tasks set urgency='critical' where id in ($1, $2)",
          [first.task_id, second.task_id],
        );
        await expect(read(admin)).resolves.toEqual([
          expect.objectContaining({ taskId: separate.task_id }),
        ]);

        await accountEvent(A, "active");
        const third = await accountEvent(A, "inactive");
        await expect(read(admin)).resolves.toEqual([
          expect.objectContaining({ taskId: third.task_id }),
          expect.objectContaining({ taskId: separate.task_id }),
        ]);
        await db.query(
          "update public.mission_control_tasks set status='completed', completed_at=clock_timestamp() where id=$1",
          [third.task_id],
        );
        await expect(read(admin)).resolves.toEqual([
          expect.objectContaining({ taskId: separate.task_id }),
        ]);
      }));

    it("backfills only the current restriction and never falls back to an earlier open task", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        await accountEvent(A, "inactive");
        await accountEvent(A, "active");
        const current = await accountEvent(A, "inactive");

        await db.query(migrationBody(`rollback_${migration}`));
        await expect(read(admin)).resolves.toEqual([]);
        await db.query(migrationBody(migration));
        await expect(read(admin)).resolves.toEqual([
          expect.objectContaining({ taskId: current.task_id }),
        ]);

        await db.query(migrationBody(`rollback_${migration}`));
        await db.query(
          "update public.mission_control_tasks set status='completed', completed_at=clock_timestamp() where id=$1",
          [current.task_id],
        );
        await db.query(migrationBody(migration));
        await expect(read(admin)).resolves.toEqual([]);
      }));

    it("replaces a restricted item with a critical disconnected one that only the source closing its task ends, and never undoes a dismissal", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const adminA = await staff(db, A, "admin");
        const financeA = await staff(db, A, "finance");

        await accountEvent(A, "inactive");
        await expect(accountEvent(A, null)).resolves.toMatchObject({
          status: "disconnected",
        });

        const task = await taskOf(A, "payment_account_disconnected");

        await expect(read(adminA)).resolves.toEqual([
          expect.objectContaining({
            taskId: task,
            issueType: "payment_account_disconnected",
            issueLabel: "Payment account disconnected",
            urgency: "critical",
            summary: DISCONNECTED,
            destination: "payment_settings",
          }),
        ]);
        await expect(read(financeA)).resolves.toEqual([]);

        await accountEvent(A, "active");
        await expect(read(adminA)).resolves.toHaveLength(1);

        await role(db, null);
        await db.query(
          "update public.mission_control_tasks set status='completed', completed_at=clock_timestamp() where id=$1",
          [task],
        );
        await expect(read(adminA)).resolves.toEqual([]);

        await db.query(
          "update public.mission_control_tasks set status='open', completed_at=null where id=$1",
          [task],
        );
        await expect(read(adminA)).resolves.toEqual([
          expect.objectContaining({ taskId: task }),
        ]);

        await db.query(
          "update public.mission_control_attention_items set status='dismissed', dismissed_at=now() where task_id=$1",
          [task],
        );
        await db.query(
          "update public.mission_control_tasks set urgency='high' where id=$1",
          [task],
        );
        await expect(read(adminA)).resolves.toEqual([]);
      }));
  },
);
