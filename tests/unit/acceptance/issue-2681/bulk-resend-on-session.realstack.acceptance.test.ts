import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  giftIntake,
  giftOf,
  inTx,
  legacySagaGift,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { requestReceiptResendsArgs } from "../../../../packages/api/src/admin/contribution-batches/command-args";
import { approveStagedGiftArgs } from "../../../../packages/api/src/admin/contribution-operations/session-command-args";
import { CONTRIBUTION_RECEIPT_RESEND_EVENT } from "../../../../packages/api/src/workflows/events";
import { receiptResendPickupArgs } from "../../../../packages/api/src/workflows/receipt-resend-pickup";

type Org = { tenant: string; profile: string };

type ItemStatus = "pending" | "running" | "succeeded" | "skipped" | "failed";

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations/20270214010000_al2681_close_running_resend_batches.sql",
);

const UNKNOWN_OUTCOME_TEXT =
  "This receipt batch was closed while this receipt was being sent, so whether it went out is unknown. Check the gift's receipt status before sending again.";

const REASON = "Bulk receipt resend requested from Contribution Hub.";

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

function named(schema: string, fn: string, args: Record<string, unknown>) {
  const keys = Object.keys(args);

  return {
    sql: `SELECT ${schema}.${fn}(${keys
      .map((key, index) => `${key} => $${index + 1}`)
      .join(", ")}) AS r`,
    params: keys.map((key) => {
      const value = args[key];

      const textArray =
        Array.isArray(value) && value.every((item) => typeof item === "string");

      return value !== null && typeof value === "object" && !textArray
        ? JSON.stringify(value)
        : value;
    }),
  };
}

describe("AL-2681: close running resend batches migration contract", () => {
  it("ships migration 20270214010000 that changes rows only, sets a lock timeout, prints its counts, opens no task, and keeps a Down that reopens nothing", () => {
    const sql = migrationText();

    const statements = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");

    expect(sql).toMatch(/SET\s+LOCAL\s+lock_timeout\s*=\s*'5s'/i);
    expect(sql).toMatch(/RAISE\s+NOTICE\s+'Closed % running receipt resend/i);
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
    expect(statements).not.toMatch(/INSERT\s+INTO/i);
  });
});

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the bulk receipt resend on the caller's session, and the close of running resend batches (real PG17, two organizations)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function asStaff(
      who: Staff,
      fn: string,
      args: Record<string, unknown>,
    ) {
      const call = named("public", fn, args);

      return await asCaller(db, who, call.sql, call.params);
    }

    async function asWorker(fn: string, args: Record<string, unknown>) {
      const call = named("public", fn, args);

      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const answer = await attempt(db, call.sql, call.params);
      await role(db, null);

      return answer;
    }

    async function postedGift(side: Side, who: Staff) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [side.entity],
      );

      const intake = await giftIntake(db, side, { lines: [{ amount: 7500 }] });
      await pay(db, intake);
      const gift = (await giftOf(db, intake.donationId))!;
      await role(db, null);

      const revision = (
        await db.query(
          "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id = $1",
          [gift.id],
        )
      ).rows[0]!.rev as string;

      outcomeOf(
        await asStaff(
          who,
          "approve_and_post_staged_gift",
          approveStagedGiftArgs({
            tenantId: side.tenant,
            stagedGiftId: gift.id as string,
            expectedUpdatedAt: revision,
            idempotencyKey: randomUUID(),
            reason: "",
          }),
        ),
      );

      return { id: intake.donationId, stagedGiftId: gift.id as string };
    }

    async function versionBinding(
      tenant: string,
      stage: string,
      intent: "primary" | "copy",
    ) {
      const result = await db.query(
        `select f.id,f.donor_id from public.posted_gifts g join public.gift_receipt_facts f
           on (g.tenant_id,g.id)=(f.tenant_id,f.posted_gift_id)
          where g.tenant_id=$1 and g.staged_gift_id=$2 and f.facts_version=1`,
        [tenant, stage],
      );

      return {
        intent,
        factsVersion: 1,
        factsId: result.rows[0].id,
        donorId: result.rows[0].donor_id,
        receiptReason: "first",
        requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      };
    }

    async function tenantRows(tenant: string) {
      await role(db, null);
      const rows: Record<string, unknown[]> = {};

      for (const table of [
        "contribution_operation_batches",
        "contribution_operation_batch_items",
        "workflow_dispatch_requests",
        "audit_logs",
        "mission_control_tasks",
        "mission_control_task_links",
        "staged_gifts",
        "donations",
      ]) {
        rows[table] = (
          await db.query(
            `SELECT to_jsonb(t) AS row FROM public.${table} AS t
              WHERE tenant_id = $1 ORDER BY id`,
            [tenant],
          )
        ).rows.map((row) => row.row);
      }

      return rows;
    }

    it("queues A's receipt from the arguments the route builds, skips B's gift in the same call without touching B, hands A's row to the worker's own pickup, and refuses that key to another A staff member", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const financeA = await staff(db, A, "finance");
        const financeA2 = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");
        const giftA = await postedGift(A, financeA);
        const giftB = await postedGift(B, financeB);
        const token = randomUUID();
        const beforeB = await tenantRows(B.tenant);

        const args = requestReceiptResendsArgs({
          tenantId: A.tenant,
          confirmationToken: ` ${token} `,
          reason: REASON,
          records: [
            { ...giftA, receiptStatus: "sent", payload: {} },
            { ...giftB, receiptStatus: "sent", payload: {} },
          ],
          previewSnapshot: null,
        });

        const answer = outcomeOf(
          await asStaff(financeA, "request_receipt_resends", args),
        ) as {
          outcome: string;
          batch: {
            status: string;
            summary: Record<string, number>;
            results: {
              status: string;
              skipReason: string | null;
              dispatchRequestId: string | null;
            }[];
          };
        };

        expect(answer.outcome).toBe("completed");
        expect(answer.batch.status).toBe("complete");
        expect(answer.batch.summary).toMatchObject({
          processed: 2,
          succeeded: 1,
          skipped: 1,
          failed: 0,
        });
        expect(answer.batch.results[1]).toMatchObject({
          status: "skipped",
          skipReason: "contribution_not_found",
          dispatchRequestId: null,
        });

        const dispatchRequestId = answer.batch.results[0]!.dispatchRequestId!;

        await role(db, null);
        expect(
          (
            await db.query(
              `SELECT tenant_id, status, idempotency_key, subject_id, context
                 FROM public.workflow_dispatch_requests WHERE id = $1`,
              [dispatchRequestId],
            )
          ).rows,
        ).toEqual([
          {
            tenant_id: A.tenant,
            status: "pending",
            idempotency_key: `receipt-resend/batch/${token}/0`,
            subject_id: giftA.stagedGiftId,
            context: {
              ...(await versionBinding(
                A.tenant,
                giftA.stagedGiftId,
                "primary",
              )),
              donationId: giftA.id,
              resendOf: null,
              requestedBy: financeA.assignment,
            },
          },
        ]);
        expect(await tenantRows(B.tenant)).toEqual(beforeB);

        const pickup = outcomeOf(
          await asWorker(
            "record_workflow_dispatch_outcome",
            receiptResendPickupArgs({
              dispatchRequestId,
              eventId: `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${dispatchRequestId}`,
            }),
          ),
        );

        expect(pickup.outcome).toBe("recorded");

        const replay = outcomeOf(
          await asStaff(financeA, "request_receipt_resends", args),
        ) as { outcome: string; batch: { results: unknown[] } };

        expect(replay.outcome).toBe("replay");
        expect(replay.batch.results).toEqual(answer.batch.results);

        const other = await asStaff(financeA2, "request_receipt_resends", args);
        expect(other.ok).toBe(false);
        expect(other.code).toBe("42501");
      }));

    async function sentReceipt(tenant: string, stagedGiftId: string) {
      await role(db, null);

      const donorId = (
        await db.query(
          "SELECT donor_id FROM public.staged_gifts WHERE tenant_id = $1 AND id = $2",
          [tenant, stagedGiftId],
        )
      ).rows[0]!.donor_id as string;

      return (
        await db.query(
          `INSERT INTO public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, status, resend_message_id,
             purpose, source_kind, source_id, staged_gift_id, recipient_kind, recipient_id,
             requested_at, consent, request_digest, metadata
           )
           VALUES (
             $1, $2, $3, 'sent', $4,
             'receipt', 'staged_gift', $5, $5, 'donor', $6,
             clock_timestamp(), '{"allowed":true}'::jsonb, repeat('a', 64), '{"source":"test"}'::jsonb
           )
           RETURNING id`,
          [
            tenant,
            `receipt-log-${randomUUID()}`,
            `corr-${randomUUID()}`,
            `msg-${randomUUID()}`,
            stagedGiftId,
            donorId,
          ],
        )
      ).rows[0]!.id as string;
    }

    async function dispatchContext(dispatchRequestId: string) {
      await role(db, null);

      return (
        await db.query(
          "SELECT context FROM public.workflow_dispatch_requests WHERE id = $1",
          [dispatchRequestId],
        )
      ).rows[0]?.context as Record<string, unknown> | undefined;
    }

    it("queues a confirmed copy of a sent receipt with that sent delivery as its parent, keeps a first send in the same call parentless, and replays the same request to the same single dispatch row", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const financeA = await staff(db, A, "finance");
        const copied = await postedGift(A, financeA);
        const first = await postedGift(A, financeA);
        const parent = await sentReceipt(A.tenant, copied.stagedGiftId);
        const token = randomUUID();

        const args = requestReceiptResendsArgs({
          tenantId: A.tenant,
          confirmationToken: token,
          reason: REASON,
          records: [
            { ...copied, receiptStatus: "sent", payload: {} },
            { ...first, receiptStatus: "not_sent", payload: {} },
          ],
          previewSnapshot: null,
        });

        const answer = outcomeOf(
          await asStaff(financeA, "request_receipt_resends", args),
        ) as {
          outcome: string;
          batch: {
            summary: Record<string, number>;
            results: { status: string; dispatchRequestId: string | null }[];
          };
        };

        expect(answer.outcome).toBe("completed");
        expect(answer.batch.summary).toMatchObject({
          processed: 2,
          succeeded: 2,
          skipped: 0,
          failed: 0,
        });

        const [copyItem, firstItem] = answer.batch.results;

        expect(await dispatchContext(copyItem!.dispatchRequestId!)).toEqual({
          ...(await versionBinding(A.tenant, copied.stagedGiftId, "copy")),
          donationId: copied.id,
          resendOf: parent,
          requestedBy: financeA.assignment,
        });
        expect(await dispatchContext(firstItem!.dispatchRequestId!)).toEqual({
          ...(await versionBinding(A.tenant, first.stagedGiftId, "primary")),
          donationId: first.id,
          resendOf: null,
          requestedBy: financeA.assignment,
        });

        const replay = outcomeOf(
          await asStaff(financeA, "request_receipt_resends", args),
        ) as { outcome: string; batch: { results: unknown[] } };

        expect(replay.outcome).toBe("replay");
        expect(replay.batch.results).toEqual(answer.batch.results);

        await role(db, null);
        expect(
          (
            await db.query(
              `SELECT count(*)::int AS c FROM public.workflow_dispatch_requests
                WHERE tenant_id = $1 AND subject_id = $2`,
              [A.tenant, copied.stagedGiftId],
            )
          ).rows[0].c,
        ).toBe(1);

        const changedChoice = await asStaff(
          financeA,
          "request_receipt_resends",
          requestReceiptResendsArgs({
            tenantId: A.tenant,
            confirmationToken: token,
            reason: REASON,
            records: [
              { ...copied, receiptStatus: "not_sent", payload: {} },
              { ...first, receiptStatus: "not_sent", payload: {} },
            ],
            previewSnapshot: null,
          }),
        );

        expect(changedChoice.ok).toBe(false);
        expect(changedChoice.code).toBe("23505");
      }));

    async function org(label: string): Promise<Org> {
      const tenant = randomUUID();
      const profile = randomUUID();
      await role(db, null);
      await db.query(
        "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, $1::uuid::text)",
        [tenant, `Resend close ${label}`],
      );
      await db.query("INSERT INTO auth.users (id) VALUES ($1)", [profile]);
      await db.query(
        `INSERT INTO public.profiles (id, user_id, tenant_id, email)
         VALUES ($1, $1, $2, $3) ON CONFLICT (id) DO NOTHING`,
        [profile, tenant, `resend-close-${tenant.slice(0, 8)}@example.test`],
      );

      return { tenant, profile };
    }

    async function batch(
      owner: Org,
      status: string,
      executionMode: string,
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
         VALUES ($1::uuid, $2, 'resend_receipt', 'low', 'bulk_action', $3, $4, $5, $6, $7, $8, $9,
                 'Reviewed batch', '{"records":[]}'::jsonb,
                 jsonb_build_object('confirmationToken', $1::text), $10,
                 now() - interval '1 hour', CASE WHEN $11::boolean THEN now() - interval '50 minutes' END)`,
        [
          id,
          owner.tenant,
          status,
          executionMode,
          itemStatuses.length,
          counted.length,
          counted.filter((item) => item === "succeeded").length,
          counted.filter((item) => item === "skipped").length,
          counted.filter((item) => item === "failed").length,
          owner.profile,
          finished,
        ],
      );

      const items: string[] = [];

      for (const [index, itemStatus] of itemStatuses.entries()) {
        const donation = (await legacySagaGift(db, owner.tenant)).donation_id;
        const final = itemStatus !== "pending" && itemStatus !== "running";

        items.push(
          (
            await db.query(
              `INSERT INTO public.contribution_operation_batch_items
                 (batch_id, tenant_id, record_index, resource_type, resource_id, donation_id,
                  status, error_message, payload, result, processed_at)
               VALUES ($1, $2, $3, 'donation', $4, $4, $5::text,
                       CASE WHEN $5::text = 'failed' THEN 'Earlier failure' END,
                       '{}'::jsonb, '{}'::jsonb,
                       CASE WHEN $6::boolean THEN now() - interval '55 minutes' END)
               RETURNING id`,
              [id, owner.tenant, index, donation, itemStatus, final],
            )
          ).rows[0].id as string,
        );
      }

      return { id, items };
    }

    async function rowOf(table: string, id: string) {
      return (
        await db.query(
          `SELECT to_jsonb(t) AS row FROM public.${table} AS t WHERE id = $1`,
          [id],
        )
      ).rows[0]?.row as Record<string, unknown> | undefined;
    }

    async function itemRow(itemId: string) {
      return (
        await db.query(
          `SELECT status, error_code, error_message, skip_reason,
                  task_id IS NOT NULL AS has_task, processed_at IS NOT NULL AS processed
             FROM public.contribution_operation_batch_items WHERE id = $1`,
          [itemId],
        )
      ).rows[0];
    }

    async function batchRow(batchId: string) {
      return (
        await db.query(
          `SELECT status, processed_count, succeeded_count, skipped_count,
                  failed_count, follow_up_task_count,
                  finished_at IS NOT NULL AS finished,
                  cancelled_at IS NOT NULL AS cancelled
             FROM public.contribution_operation_batches WHERE id = $1`,
          [batchId],
        )
      ).rows[0];
    }

    async function tally(batchId: string) {
      return (
        await db.query(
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
      ).rows[0] as Record<string, number>;
    }

    async function sideRows(tenant: string) {
      const rows: Record<string, number> = {};

      for (const table of [
        "mission_control_tasks",
        "mission_control_task_links",
        "mission_control_task_events",
        "workflow_dispatch_requests",
        "audit_logs",
      ]) {
        rows[table] = (
          await db.query(
            `SELECT count(*)::int AS c FROM public.${table} WHERE tenant_id = $1`,
            [tenant],
          )
        ).rows[0].c as number;
      }

      return rows;
    }

    it("cancels every running resend batch from its own items, skips pending items, ends running items as outcome unknown with no task, leaves finished batches and rows byte-equal, writes no side row, and changes nothing on a second run", () =>
      inTx(db, async () => {
        const bodySql = migrationBodyWithoutTx(migrationText());
        const A = await org("A");
        const B = await org("B");

        const resendA = await batch(A, "running", "background", [
          "pending",
          "running",
          "succeeded",
        ]);

        const immediateA = await batch(A, "running", "immediate", []);

        const finishedA = await batch(A, "complete_with_issues", "background", [
          "failed",
          "succeeded",
        ]);

        const resendB = await batch(B, "running", "background", [
          "running",
          "pending",
        ]);

        await role(db, null);
        const sideBefore = [await sideRows(A.tenant), await sideRows(B.tenant)];

        const untouched = [
          ["contribution_operation_batches", finishedA.id],
          ...finishedA.items.map((id) => [
            "contribution_operation_batch_items",
            id,
          ]),
          ["contribution_operation_batch_items", resendA.items[2]!],
        ] as const;

        const untouchedBefore = await Promise.all(
          untouched.map(([table, id]) => rowOf(table, id)),
        );

        await db.query(bodySql);

        expect(await itemRow(resendA.items[0]!)).toEqual({
          status: "skipped",
          error_code: null,
          error_message: null,
          skip_reason: "batch_closed",
          has_task: false,
          processed: true,
        });
        expect(await itemRow(resendA.items[1]!)).toEqual({
          status: "failed",
          error_code: "outcome_unknown",
          error_message: UNKNOWN_OUTCOME_TEXT,
          skip_reason: null,
          has_task: false,
          processed: true,
        });
        expect(await itemRow(resendB.items[0]!)).toMatchObject({
          status: "failed",
          error_code: "outcome_unknown",
          has_task: false,
        });
        expect(await itemRow(resendB.items[1]!)).toMatchObject({
          status: "skipped",
          skip_reason: "batch_closed",
        });

        for (const closed of [resendA, immediateA, resendB]) {
          expect(await batchRow(closed.id)).toEqual({
            status: "cancelled",
            ...(await tally(closed.id)),
            finished: true,
            cancelled: true,
          });
        }

        expect(await batchRow(immediateA.id)).toMatchObject({
          processed_count: 0,
          succeeded_count: 0,
          skipped_count: 0,
          failed_count: 0,
        });
        expect(await batchRow(resendA.id)).toMatchObject({
          processed_count: 3,
          succeeded_count: 1,
          skipped_count: 1,
          failed_count: 1,
          follow_up_task_count: 0,
        });

        expect(
          await Promise.all(untouched.map(([table, id]) => rowOf(table, id))),
        ).toEqual(untouchedBefore);
        expect([await sideRows(A.tenant), await sideRows(B.tenant)]).toEqual(
          sideBefore,
        );

        const afterFirst = await Promise.all(
          [resendA, immediateA, resendB].flatMap((closed) => [
            rowOf("contribution_operation_batches", closed.id),
            ...closed.items.map((id) =>
              rowOf("contribution_operation_batch_items", id),
            ),
          ]),
        );

        await db.query(bodySql);

        expect(
          await Promise.all(
            [resendA, immediateA, resendB].flatMap((closed) => [
              rowOf("contribution_operation_batches", closed.id),
              ...closed.items.map((id) =>
                rowOf("contribution_operation_batch_items", id),
              ),
            ]),
          ),
        ).toEqual(afterFirst);
        expect(
          (
            await db.query(
              "SELECT count(*)::int AS c FROM public.contribution_operation_batches WHERE status = 'running' AND tenant_id = ANY($1::uuid[])",
              [[A.tenant, B.tenant]],
            )
          ).rows[0].c,
        ).toBe(0);
      }));
  },
);
