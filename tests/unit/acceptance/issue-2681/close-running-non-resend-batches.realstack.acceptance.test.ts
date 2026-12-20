import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  legacySagaGift,
  role,
} from "./wp8a-rest1-harness";
import { readRowId } from "./postgres-result";
import type { Row } from "./wp8a-rest2a-harness";
import type { Tables } from "@asym/database/types";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations/20270213010000_al2681_close_running_non_resend_batches.sql",
);

const TASK_TITLE = "Resolve bulk contribution action failure";

const UNKNOWN_OUTCOME_TEXT =
  "This bulk action was closed while this item was running, so whether its change was applied is unknown. Check the gift before acting on it.";

function migrationText() {
  return existsSync(MIGRATION_PATH)
    ? readFileSync(MIGRATION_PATH, "utf-8")
    : "";
}

function migrationBodyWithoutTx(sql: string): string {
  const body = sql
    .replaceAll(/^\s*BEGIN\s*;\s*$/gim, "")
    .replaceAll(/^\s*COMMIT\s*;\s*$/gim, "")
    .trim();

  return body.length > 0 ? body : "SELECT 1";
}

type Org = { tenant: string; profile: string };

type ItemStatus = "pending" | "running" | "succeeded" | "skipped" | "failed";

async function org(db: Client, label: string): Promise<Org> {
  const tenant = randomUUID();
  const profile = randomUUID();
  await role(db, null);
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, $1::uuid::text)",
    [tenant, `Batch close ${label}`],
  );
  await db.query("INSERT INTO auth.users (id) VALUES ($1)", [profile]);
  await db.query(
    `INSERT INTO public.profiles (id, user_id, tenant_id, email)
     VALUES ($1, $1, $2, $3) ON CONFLICT (id) DO NOTHING`,
    [profile, tenant, `batch-close-${tenant.slice(0, 8)}@example.test`],
  );

  return { tenant, profile };
}

async function batch(
  db: Client,
  owner: Org,
  operation: string,
  status: string,
  itemStatuses: ItemStatus[],
) {
  const id = randomUUID();
  const finished = status !== "running";

  const counted = itemStatuses.filter(
    (item) => item !== "pending" && item !== "running",
  );

  await db.query(
    `INSERT INTO public.contribution_operation_batches
       (id, tenant_id, operation, risk_level, source_surface, status, execution_mode,
        total_count, processed_count, succeeded_count, skipped_count, failed_count,
        reason, selection_snapshot, confirmation_snapshot, created_by_profile_id,
        started_at, finished_at)
     VALUES ($1::uuid, $2, $3, $4, 'bulk_action', $5, 'background', $6, $7, $8, $9, $10,
             'Reviewed batch', '{"records":[]}'::jsonb,
             jsonb_build_object('confirmationToken', $1::text), $11,
             now() - interval '1 hour', CASE WHEN $12::boolean THEN now() - interval '50 minutes' END)`,
    [
      id,
      owner.tenant,
      operation,
      operation === "resend_receipt" ? "low" : "high",
      status,
      itemStatuses.length,
      counted.length,
      counted.filter((item) => item === "succeeded").length,
      counted.filter((item) => item === "skipped").length,
      counted.filter((item) => item === "failed").length,
      owner.profile,
      finished,
    ],
  );

  const items: { id: string; donation: string; status: ItemStatus }[] = [];

  for (const [index, itemStatus] of itemStatuses.entries()) {
    const donation = (await legacySagaGift(db, owner.tenant)).donation_id;
    const final = itemStatus !== "pending" && itemStatus !== "running";

    const item = readRowId(
      (
        await db.query(
          `INSERT INTO public.contribution_operation_batch_items
           (batch_id, tenant_id, record_index, resource_type, resource_id, donation_id,
            status, error_message, payload, result, processed_at)
         VALUES ($1, $2, $3, 'donation', $4, $4, $5::text,
                 CASE WHEN $5::text = 'failed' THEN 'Earlier failure' END,
                 '{"amount":2500}'::jsonb, '{}'::jsonb,
                 CASE WHEN $6::boolean THEN now() - interval '55 minutes' END)
         RETURNING id`,
          [id, owner.tenant, index, donation, itemStatus, final],
        )
      ).rows[0],
    );

    items.push({ id: item, donation, status: itemStatus });
  }

  return { id, items };
}

async function snapshot(db: Client, tenant: string) {
  const tables = [
    "contribution_operation_batches",
    "contribution_operation_batch_items",
    "mission_control_tasks",
    "mission_control_task_links",
    "mission_control_task_events",
    "mission_control_queues",
  ];

  const rows: Record<string, unknown[]> = {};

  for (const table of tables) {
    rows[table] = (
      await db.query<{ row: unknown }>(
        `SELECT to_jsonb(t) AS row FROM public.${table} AS t
          WHERE tenant_id = $1 ORDER BY id`,
        [tenant],
      )
    ).rows.map((row) => row.row);
  }

  return rows;
}

async function rowOf(db: Client, table: string, id: string) {
  return (
    await db.query<{ row: Row }>(
      `SELECT to_jsonb(t) AS row FROM public.${table} AS t WHERE id = $1`,
      [id],
    )
  ).rows[0]?.row;
}

async function taskOf(db: Client, itemId: string) {
  const task = (
    await db.query(
      `SELECT t.tenant_id, t.title, t.description, t.status, t.urgency,
              t.source_module, t.issue_type, t.assignee_profile_id, t.due_at,
              t.created_by_profile_id, t.created_by_kind,
              q.key AS queue_key, q.name AS queue_name
         FROM public.contribution_operation_batch_items AS i
         JOIN public.mission_control_tasks AS t
           ON t.tenant_id = i.tenant_id AND t.id = i.task_id
         JOIN public.mission_control_queues AS q
           ON q.tenant_id = t.tenant_id AND q.id = t.queue_id
        WHERE i.id = $1`,
      [itemId],
    )
  ).rows;

  const links = (
    await db.query(
      `SELECT l.record_type, l.record_id, l.relationship, l.metadata
         FROM public.contribution_operation_batch_items AS i
         JOIN public.mission_control_task_links AS l
           ON l.tenant_id = i.tenant_id AND l.task_id = i.task_id
        WHERE i.id = $1`,
      [itemId],
    )
  ).rows;

  const events = (
    await db.query(
      `SELECT e.actor_profile_id, e.event_type, e.details
         FROM public.contribution_operation_batch_items AS i
         JOIN public.mission_control_task_events AS e
           ON e.tenant_id = i.tenant_id AND e.task_id = i.task_id
        WHERE i.id = $1`,
      [itemId],
    )
  ).rows;

  return { task, links, events };
}

async function itemRow(db: Client, itemId: string) {
  return (
    await db.query<
      Pick<
        Tables<"contribution_operation_batch_items">,
        "status" | "error_code" | "error_message" | "skip_reason"
      > & { has_task: boolean; processed: boolean }
    >(
      `SELECT status, error_code, error_message, skip_reason,
              task_id IS NOT NULL AS has_task, processed_at IS NOT NULL AS processed
         FROM public.contribution_operation_batch_items WHERE id = $1`,
      [itemId],
    )
  ).rows[0];
}

async function batchRow(db: Client, batchId: string) {
  return (
    await db.query<
      Pick<
        Tables<"contribution_operation_batches">,
        | "status"
        | "created_by_profile_id"
        | "total_count"
        | "processed_count"
        | "succeeded_count"
        | "skipped_count"
        | "failed_count"
        | "follow_up_task_count"
      > & { finished: boolean; cancelled: boolean }
    >(
      `SELECT status, created_by_profile_id, total_count, processed_count,
              succeeded_count, skipped_count, failed_count, follow_up_task_count,
              finished_at IS NOT NULL AS finished,
              cancelled_at IS NOT NULL AS cancelled
         FROM public.contribution_operation_batches WHERE id = $1`,
      [batchId],
    )
  ).rows[0];
}

async function rowsOf(
  db: Client,
  keys: readonly (readonly [string, string])[],
) {
  const rows: (Row | undefined)[] = [];

  for (const [table, id] of keys) {
    rows.push(await rowOf(db, table, id));
  }

  return rows;
}

async function tally(db: Client, batchId: string) {
  return must(
    (
      await db.query<{
        processed_count: number;
        succeeded_count: number;
        skipped_count: number;
        failed_count: number;
        follow_up_task_count: number;
      }>(
        `SELECT count(*) FILTER (WHERE status IN ('succeeded', 'skipped', 'failed'))::int AS processed_count,
              count(*) FILTER (WHERE status = 'succeeded')::int AS succeeded_count,
              count(*) FILTER (WHERE status = 'skipped')::int AS skipped_count,
              count(*) FILTER (WHERE status = 'failed')::int AS failed_count,
              count(*) FILTER (WHERE status IN ('succeeded', 'skipped', 'failed')
                                 AND task_id IS NOT NULL)::int AS follow_up_task_count
         FROM public.contribution_operation_batch_items
        WHERE batch_id = $1`,
        [batchId],
      )
    ).rows[0],
  );
}

describe("AL-2681: close running non-resend batches migration contract", () => {
  it("ships migration 20270213010000 that changes rows only, sets a lock timeout, prints its counts, and keeps a Down that reopens nothing", () => {
    const sql = migrationText();

    const statements = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");

    expect(sql).toMatch(/SET\s+LOCAL\s+lock_timeout/i);
    expect(sql).toMatch(/RAISE\s+NOTICE/i);
    expect(sql).toMatch(/--\s*Check\s+begins/i);
    expect(sql).toMatch(/--\s*Check\s+ends/i);
    expect(sql).toMatch(/--\s*Down\s+begins/i);
    expect(sql).toMatch(/--\s*Down\s+ends/i);
    expect(statements).toMatch(
      /UPDATE\s+public\.contribution_operation_batches/i,
    );
    expect(statements).not.toMatch(
      /\b(CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/i,
    );
    expect(statements).not.toMatch(/DELETE\s+FROM/i);
  });
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: running refund, relink and correction batches get an end state on real PG17",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("cancels every running non-resend batch in its own organization, skips its pending items, fails its running items with one task each, and leaves resend batches, finished batches and the other organization unchanged", () =>
      inTx(db, async () => {
        const bodySql = migrationBodyWithoutTx(migrationText());
        const A = await org(db, "A");
        const B = await org(db, "B");

        const refundA = await batch(db, A, "refund", "running", [
          "pending",
          "running",
          "succeeded",
        ]);

        const correctionA = await batch(db, A, "amount_correction", "running", [
          "pending",
        ]);

        const resendA = await batch(db, A, "resend_receipt", "running", [
          "pending",
          "running",
        ]);

        const finishedA = await batch(db, A, "refund", "complete_with_issues", [
          "failed",
          "succeeded",
        ]);

        const resendB = await batch(db, B, "resend_receipt", "running", [
          "pending",
          "running",
        ]);

        const finishedB = await batch(db, B, "refund", "failed", ["failed"]);

        const taskB = randomUUID();
        await db.query(
          `INSERT INTO public.mission_control_tasks
             (id, tenant_id, title, description, status, urgency, source_module, issue_type,
              created_by_profile_id, created_by_kind)
           VALUES ($1, $2, $3, 'Earlier failure', 'open', 'critical',
                   'contribution_operations', 'provider_failed', $4, 'human')`,
          [taskB, B.tenant, TASK_TITLE, B.profile],
        );
        await db.query(
          `INSERT INTO public.mission_control_task_links (tenant_id, task_id, record_type, record_id)
           VALUES ($1, $2, 'contribution', $3)`,
          [B.tenant, taskB, must(finishedB.items[0]).donation],
        );
        await db.query(
          `INSERT INTO public.mission_control_task_events (tenant_id, task_id, actor_profile_id, event_type)
           VALUES ($1, $2, $3, 'created')`,
          [B.tenant, taskB, B.profile],
        );
        await db.query(
          "UPDATE public.contribution_operation_batch_items SET task_id = $1 WHERE id = $2",
          [taskB, must(finishedB.items[0]).id],
        );

        const untouched = [
          ["contribution_operation_batch_items", must(refundA.items[2]).id],
          ["contribution_operation_batches", resendA.id],
          ...resendA.items.map((item): [string, string] => [
            "contribution_operation_batch_items",
            item.id,
          ]),
          ["contribution_operation_batches", finishedA.id],
          ...finishedA.items.map((item): [string, string] => [
            "contribution_operation_batch_items",
            item.id,
          ]),
        ] as const;

        const untouchedBefore = await rowsOf(db, untouched);

        const before = { B: await snapshot(db, B.tenant) };

        expect(before.B.contribution_operation_batches).toHaveLength(2);

        const expected = must(
          (
            await db.query<{ batches: number; items: number; tasks: number }>(
              `SELECT count(DISTINCT b.id)::int AS batches,
                    count(i.id) FILTER (WHERE i.status IN ('pending', 'running'))::int AS items,
                    count(i.id) FILTER (WHERE i.status = 'running')::int AS tasks
               FROM public.contribution_operation_batches AS b
               LEFT JOIN public.contribution_operation_batch_items AS i
                 ON i.tenant_id = b.tenant_id AND i.batch_id = b.id
              WHERE b.status = 'running' AND b.operation <> 'resend_receipt'`,
            )
          ).rows[0],
        );

        expect(expected.batches).toBeGreaterThanOrEqual(2);

        const notices: string[] = [];

        const onNotice = (msg: { message?: string }) => {
          if (msg.message) {
            notices.push(msg.message);
          }
        };

        db.on("notice", onNotice);

        try {
          await db.query(bodySql);

          for (const closed of [refundA, correctionA]) {
            const row = await rowOf(
              db,
              "contribution_operation_batches",
              closed.id,
            );

            expect(row?.status, "the batch has an end state").toBe("cancelled");
            expect(row?.finished_at).not.toBeNull();
            expect(row).toMatchObject(await tally(db, closed.id));
          }

          for (const pending of [
            must(refundA.items[0]),
            must(correctionA.items[0]),
          ]) {
            await expect(
              rowOf(db, "contribution_operation_batch_items", pending.id),
            ).resolves.toMatchObject({
              status: "skipped",
              skip_reason: "batch_closed",
              task_id: null,
            });
          }

          const running = await rowOf(
            db,
            "contribution_operation_batch_items",
            must(refundA.items[1]).id,
          );

          expect(running).toMatchObject({
            status: "failed",
            error_code: "outcome_unknown",
          });
          expect(running?.task_id).toEqual(expect.any(String));

          const tasksA = (
            await db.query<{ row: Row }>(
              "SELECT to_jsonb(t) AS row FROM public.mission_control_tasks AS t WHERE tenant_id = $1",
              [A.tenant],
            )
          ).rows.map((row) => row.row);

          const queueA = (
            await db.query<
              Pick<Tables<"mission_control_queues">, "id" | "name">
            >(
              "SELECT id, name FROM public.mission_control_queues WHERE tenant_id = $1 AND key = 'finance_operations'",
              [A.tenant],
            )
          ).rows;

          const queueId: unknown = expect.any(String);

          expect(queueA).toEqual([{ id: queueId, name: "Finance Operations" }]);
          expect(tasksA, "exactly one task, for the running item").toEqual([
            expect.objectContaining({
              id: running?.task_id,
              tenant_id: A.tenant,
              title: TASK_TITLE,
              description: running?.error_message,
              status: "open",
              urgency: "critical",
              source_module: "contribution_operations",
              issue_type: "provider_failed",
              assignee_profile_id: A.profile,
              queue_id: must(queueA[0]).id,
              due_at: null,
              created_by_profile_id: A.profile,
              created_by_kind: "human",
            }),
          ]);
          expect(running?.error_message).toEqual(expect.any(String));

          const links = (
            await db.query(
              "SELECT tenant_id, record_type, record_id, relationship, metadata FROM public.mission_control_task_links WHERE task_id = $1",
              [running?.task_id],
            )
          ).rows;

          expect(links).toEqual([
            {
              tenant_id: A.tenant,
              record_type: "contribution",
              record_id: must(refundA.items[1]).donation,
              relationship: null,
              metadata: {},
            },
          ]);

          const events = (
            await db.query(
              "SELECT tenant_id, actor_profile_id, event_type, details FROM public.mission_control_task_events WHERE task_id = $1",
              [running?.task_id],
            )
          ).rows;

          expect(events).toEqual([
            {
              tenant_id: A.tenant,
              actor_profile_id: A.profile,
              event_type: "created",
              details: {
                type: "created",
                issueType: "provider_failed",
                urgency: "critical",
                linkedRecordCount: 1,
              },
            },
          ]);

          const untouchedAfter = await rowsOf(db, untouched);

          expect(untouchedAfter).toEqual(untouchedBefore);
          await expect(
            snapshot(db, B.tenant),
            "every row of the other organization is unchanged",
          ).resolves.toEqual(before.B);
          expect(resendB.items).toHaveLength(2);

          const firstNotice = new RegExp(
            `\\b${expected.batches}\\b\\D+\\b${expected.items}\\b\\D+\\b${expected.tasks}\\b`,
          );

          expect(notices.some((line) => firstNotice.test(line))).toBe(true);

          const afterFirst = {
            A: await snapshot(db, A.tenant),
            B: await snapshot(db, B.tenant),
          };

          notices.length = 0;
          await db.query(bodySql);

          expect({
            A: await snapshot(db, A.tenant),
            B: await snapshot(db, B.tenant),
          }).toEqual(afterFirst);
          expect(
            notices.some((line) => /\b0\b\D+\b0\b\D+\b0\b/.test(line)),
          ).toBe(true);
        } finally {
          db.off("notice", onNotice);
        }
      }));

    it("closes a running batch whose creator is gone and opens its task as the system, with no creator, assignee or event actor", () =>
      inTx(db, async () => {
        const bodySql = migrationBodyWithoutTx(migrationText());
        const C = await org(db, "C");

        const relink = await batch(db, C, "donor_relink", "running", [
          "running",
          "pending",
        ]);

        await db.query(
          "UPDATE public.contribution_operation_batches SET created_by_profile_id = NULL WHERE id = $1",
          [relink.id],
        );

        await db.query(bodySql);

        await expect(batchRow(db, relink.id)).resolves.toEqual({
          status: "cancelled",
          created_by_profile_id: null,
          total_count: 2,
          processed_count: 2,
          succeeded_count: 0,
          skipped_count: 1,
          failed_count: 1,
          follow_up_task_count: 1,
          finished: true,
          cancelled: true,
        });
        await expect(itemRow(db, must(relink.items[0]).id)).resolves.toEqual({
          status: "failed",
          error_code: "outcome_unknown",
          error_message: UNKNOWN_OUTCOME_TEXT,
          skip_reason: null,
          has_task: true,
          processed: true,
        });
        await expect(itemRow(db, must(relink.items[1]).id)).resolves.toEqual({
          status: "skipped",
          error_code: null,
          error_message: null,
          skip_reason: "batch_closed",
          has_task: false,
          processed: true,
        });
        await expect(taskOf(db, must(relink.items[0]).id)).resolves.toEqual({
          task: [
            {
              tenant_id: C.tenant,
              title: TASK_TITLE,
              description: UNKNOWN_OUTCOME_TEXT,
              status: "open",
              urgency: "critical",
              source_module: "contribution_operations",
              issue_type: "provider_failed",
              assignee_profile_id: null,
              due_at: null,
              created_by_profile_id: null,
              created_by_kind: "system",
              queue_key: "finance_operations",
              queue_name: "Finance Operations",
            },
          ],
          links: [
            {
              record_type: "contribution",
              record_id: must(relink.items[0]).donation,
              relationship: null,
              metadata: {},
            },
          ],
          events: [
            {
              actor_profile_id: null,
              event_type: "created",
              details: {
                type: "created",
                issueType: "provider_failed",
                urgency: "critical",
                linkedRecordCount: 1,
              },
            },
          ],
        });
      }));

    it("links a running item without a donation to its resource id, and one with neither to an empty record id", () =>
      inTx(db, async () => {
        const bodySql = migrationBodyWithoutTx(migrationText());
        const D = await org(db, "D");

        const correction = await batch(db, D, "fund_correction", "running", [
          "running",
          "running",
        ]);

        const [resourceOnly, neither] = correction.items;

        await db.query(
          "UPDATE public.contribution_operation_batch_items SET donation_id = NULL WHERE id = $1",
          [must(resourceOnly).id],
        );
        await db.query(
          "UPDATE public.contribution_operation_batch_items SET donation_id = NULL, resource_id = NULL WHERE id = $1",
          [must(neither).id],
        );

        await db.query(bodySql);

        const resourceLinks = (await taskOf(db, must(resourceOnly).id)).links;
        const neitherLinks = (await taskOf(db, must(neither).id)).links;

        expect(resourceLinks).toEqual([
          {
            record_type: "contribution",
            record_id: must(resourceOnly).donation,
            relationship: null,
            metadata: {},
          },
        ]);
        expect(neitherLinks).toEqual([
          {
            record_type: "contribution",
            record_id: "",
            relationship: null,
            metadata: {},
          },
        ]);
        await expect(batchRow(db, correction.id)).resolves.toMatchObject({
          status: "cancelled",
          failed_count: 2,
          follow_up_task_count: 2,
          cancelled: true,
        });
      }));

    it("sets cancelled_at on every batch it closes, and leaves it empty on a running resend batch and on a finished batch of a removed kind", () =>
      inTx(db, async () => {
        const bodySql = migrationBodyWithoutTx(migrationText());
        const E = await org(db, "E");

        const refund = await batch(db, E, "refund", "running", ["pending"]);

        const designation = await batch(
          db,
          E,
          "designation_correction",
          "running",
          ["running"],
        );

        const resend = await batch(db, E, "resend_receipt", "running", [
          "pending",
        ]);

        const finished = await batch(db, E, "refund", "complete_with_issues", [
          "failed",
        ]);

        await db.query(bodySql);

        await expect(batchRow(db, refund.id)).resolves.toMatchObject({
          status: "cancelled",
          cancelled: true,
        });
        await expect(batchRow(db, designation.id)).resolves.toMatchObject({
          status: "cancelled",
          cancelled: true,
        });
        await expect(batchRow(db, resend.id)).resolves.toMatchObject({
          status: "running",
          cancelled: false,
        });
        await expect(batchRow(db, finished.id)).resolves.toMatchObject({
          status: "complete_with_issues",
          cancelled: false,
        });
      }));
  },
);
