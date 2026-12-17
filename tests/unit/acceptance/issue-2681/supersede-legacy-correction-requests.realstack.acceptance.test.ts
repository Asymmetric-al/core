import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  giftIntake,
  giftOf,
  inTx,
  legacySagaGift,
  pay,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readStagedGift,
  readText,
} from "./postgres-result";

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations/20270184010000_al2681_supersede_legacy_correction_requests.sql",
);

const EXPECTED_REASON = "Retired with the legacy correction path (AL-2681)";

function migrationBodyWithoutTx(sql: string): string {
  return sql
    .replaceAll(/^\s*BEGIN\s*;\s*$/gim, "")
    .replaceAll(/^\s*COMMIT\s*;\s*$/gim, "")
    .trim();
}

async function postLineBasedGift(db: Client, side: Side, actor: Staff) {
  const intake = await giftIntake(db, side);
  await pay(db, intake);
  const stage = readStagedGift(await giftOf(db, intake.donationId));

  const revision = await db.query(
    "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
    [stage.id],
  );

  const posted = await asCaller(
    db,
    actor,
    "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS posted",
    [
      side.tenant,
      stage.id,
      readRow(revision.rows[0]).updated_at,
      randomUUID(),
      "Post fixture gift for migration check",
    ],
  );

  expect(posted.ok, posted.message).toBe(true);

  return readText(readRow(readRow(posted.rows[0]).posted).posted_gift_id);
}

describe("AL-2681: supersede legacy correction requests migration contract", () => {
  it("ships migration 20270184010000 superseding pending legacy correction requests, dismissing their open approval tasks, and documenting Down SQL", () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
    const sql = readFileSync(MIGRATION_PATH, "utf-8");
    expect(sql).toMatch(/SET\s+LOCAL\s+lock_timeout/i);
    expect(sql).toMatch(/UPDATE\s+public\.contribution_correction_requests/i);
    expect(sql).toMatch(/posted_gift_id\s+IS\s+NULL/i);
    expect(sql).toMatch(/status\s*=\s*'pending'/i);
    expect(sql).toMatch(/status\s*=\s*'superseded'/i);
    expect(sql).toMatch(/RETURNING\b/i);
    expect(sql).toMatch(/UPDATE\s+public\.mission_control_tasks/i);
    expect(sql).toMatch(/status\s*=\s*'dismissed'/i);
    expect(sql).toMatch(/dismissed_reason/i);
    expect(sql).toMatch(/status\s+IN\s*\(\s*'open'\s*,\s*'in_progress'\s*\)/i);
    expect(sql).toMatch(/RAISE\s+NOTICE/i);
    expect(sql).toMatch(/--\s*Down\s+begins/i);
    expect(sql).toMatch(/--\s*Down\s+ends/i);
    expect(sql).toMatch(/--\s+SET\s+status\s*=\s*'open'/i);
  });
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: supersede pending legacy correction requests on real PG17",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("supersedes pending legacy requests and dismisses their open or in_progress approval tasks across tenants while leaving completed tasks and posted-gift requests untouched", () =>
      inTx(db, async () => {
        expect(existsSync(MIGRATION_PATH)).toBe(true);

        const bodySql = migrationBodyWithoutTx(
          readFileSync(MIGRATION_PATH, "utf-8"),
        );

        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const requesterA = await staff(db, fx.A, "development");

        const legacyA = await legacySagaGift(db, fx.A.tenant);
        const legacyB = await legacySagaGift(db, fx.B.tenant);

        const openTaskAId = randomUUID();
        const inProgressTaskBId = randomUUID();
        const completedTaskAId = randomUUID();
        const postedTaskAId = randomUUID();
        const unrelatedOpenTaskAId = randomUUID();

        const pendingLegacyAId = randomUUID();
        const pendingLegacyBId = randomUUID();
        const pendingLegacyCompletedTaskAId = randomUUID();
        const approvedLegacyAId = randomUUID();
        const rejectedLegacyAId = randomUUID();

        const priorDecidedAt = "2026-06-01T12:00:00.000Z";
        const priorTaskTimestamp = "2026-06-02T12:00:00.000Z";

        await role(db, null);

        await db.query(
          `INSERT INTO public.mission_control_tasks
             (id, tenant_id, title, description, status, source_module, issue_type, completed_at, created_at, updated_at)
           VALUES
             ($1, $2, 'Approve correction: amount correction', 'Open legacy task A', 'open', 'contribution_operations', 'correction_review', NULL, $6::timestamptz, $6::timestamptz),
             ($3, $4, 'Approve correction: fund correction', 'In-progress legacy task B', 'in_progress', 'contribution_operations', 'correction_review', NULL, $6::timestamptz, $6::timestamptz),
             ($5, $2, 'Approve correction: receipt correction', 'Completed legacy task A', 'completed', 'contribution_operations', 'correction_review', $7::timestamptz, $6::timestamptz, $7::timestamptz),
             ($8, $2, 'Approve correction: posted change', 'Posted gift open task A', 'open', 'contribution_operations', 'correction_review', NULL, $6::timestamptz, $6::timestamptz),
             ($9, $2, 'Approve correction: unrelated task', 'Unrelated open task A', 'open', 'contribution_operations', 'correction_review', NULL, $6::timestamptz, $6::timestamptz)`,
          [
            openTaskAId,
            fx.A.tenant,
            inProgressTaskBId,
            fx.B.tenant,
            completedTaskAId,
            priorTaskTimestamp,
            priorDecidedAt,
            postedTaskAId,
            unrelatedOpenTaskAId,
          ],
        );

        await db.query(
          `INSERT INTO public.contribution_correction_requests
             (id, tenant_id, donation_id, action_type, payload, reason, source_surface, status, approval_task_id)
           VALUES
             ($1, $2, $3, 'amount_correction', '{"amount":1500}'::jsonb, 'Pending legacy A', 'contribution_hub', 'pending', $4),
             ($5, $6, $7, 'fund_correction', '{"fundId":null}'::jsonb, 'Pending legacy B', 'contribution_hub', 'pending', $8),
             ($9, $2, $3, 'receipt_correction', '{}'::jsonb, 'Pending legacy A with completed task', 'contribution_hub', 'pending', $10)`,
          [
            pendingLegacyAId,
            fx.A.tenant,
            legacyA.donation_id,
            openTaskAId,
            pendingLegacyBId,
            fx.B.tenant,
            legacyB.donation_id,
            inProgressTaskBId,
            pendingLegacyCompletedTaskAId,
            completedTaskAId,
          ],
        );

        await db.query(
          `INSERT INTO public.contribution_correction_requests
             (id, tenant_id, donation_id, action_type, payload, reason, source_surface, status, decided_at, decision_reason)
           VALUES
             ($1, $2, $3, 'amount_correction', '{"amount":1800}'::jsonb, 'Already approved', 'contribution_hub', 'approved', $4::timestamptz, 'Approved previously'),
             ($5, $2, $3, 'amount_correction', '{"amount":1900}'::jsonb, 'Already rejected', 'contribution_hub', 'rejected', $4::timestamptz, 'Rejected previously')`,
          [
            approvedLegacyAId,
            fx.A.tenant,
            legacyA.donation_id,
            priorDecidedAt,
            rejectedLegacyAId,
          ],
        );

        const postedGiftId = await postLineBasedGift(db, fx.A, financeA);

        const postedChange = await asCaller(
          db,
          requesterA,
          "SELECT public.request_contribution_change($1, $2, $3::jsonb || jsonb_build_object('reviewedRevision', 0), $4, $5, $6, $7) AS answer",
          [
            postedGiftId,
            "amount_correction",
            JSON.stringify({ amountCents: 150 }),
            "Posted gift change request",
            true,
            randomUUID(),
            false,
          ],
        );

        expect(postedChange.ok, postedChange.message).toBe(true);

        const postedRequestId = readRowId(readRow(postedChange.rows[0]).answer);

        await role(db, null);

        await db.query(
          `UPDATE public.contribution_correction_requests
              SET approval_task_id = $1
            WHERE id = $2`,
          [postedTaskAId, postedRequestId],
        );

        const readTasks = async () => {
          const result = await db.query<{
            id: string;
            row_json: unknown;
          }>(
            `SELECT id, to_jsonb(t) AS row_json
               FROM public.mission_control_tasks AS t
              WHERE id = ANY($1::uuid[])`,
            [
              [
                openTaskAId,
                inProgressTaskBId,
                completedTaskAId,
                postedTaskAId,
                unrelatedOpenTaskAId,
              ],
            ],
          );

          return new Map(
            result.rows.map((row) => [row.id, readRow(row.row_json)]),
          );
        };

        const tasksBefore = await readTasks();

        const beforeCounts = await db.query<{
          pending_requests: number;
          dismissible_tasks: number;
        }>(
          `SELECT
             count(*)::int AS pending_requests,
             (
               SELECT count(DISTINCT (mct.tenant_id, mct.id))::int
                 FROM public.contribution_correction_requests AS req
                 JOIN public.mission_control_tasks AS mct
                   ON mct.tenant_id = req.tenant_id
                  AND mct.id = req.approval_task_id
                WHERE req.posted_gift_id IS NULL
                  AND req.status = 'pending'
                  AND mct.status IN ('open', 'in_progress')
             ) AS dismissible_tasks
           FROM public.contribution_correction_requests
          WHERE posted_gift_id IS NULL
            AND status = 'pending'`,
        );

        const expectedRequests = readInteger(
          readRow(beforeCounts.rows[0]).pending_requests,
        );

        const expectedTasks = readInteger(
          readRow(beforeCounts.rows[0]).dismissible_tasks,
        );

        expect(expectedRequests).toBeGreaterThanOrEqual(3);
        expect(expectedTasks).toBeGreaterThanOrEqual(2);

        const notices: string[] = [];

        const onNotice = (msg: { message?: string }) => {
          if (msg.message) {
            notices.push(msg.message);
          }
        };

        db.on("notice", onNotice);

        try {
          await db.query(bodySql);

          const afterFirst = await db.query<{
            id: string;
            posted_gift_id: string | null;
            status: string;
            decided_at: string | null;
            decision_reason: string | null;
          }>(
            `SELECT id, posted_gift_id, status, decided_at::text AS decided_at, decision_reason
               FROM public.contribution_correction_requests
              WHERE id = ANY($1::uuid[])`,
            [
              [
                pendingLegacyAId,
                pendingLegacyBId,
                pendingLegacyCompletedTaskAId,
                approvedLegacyAId,
                rejectedLegacyAId,
                postedRequestId,
              ],
            ],
          );

          const byId = new Map(afterFirst.rows.map((row) => [row.id, row]));

          for (const id of [
            pendingLegacyAId,
            pendingLegacyBId,
            pendingLegacyCompletedTaskAId,
          ]) {
            const row = byId.get(id);
            expect(row?.posted_gift_id).toBeNull();
            expect(row?.status).toBe("superseded");
            expect(row?.decided_at).not.toBeNull();
            expect(row?.decision_reason).toBe(EXPECTED_REASON);
          }

          expect(byId.get(approvedLegacyAId)).toMatchObject({
            posted_gift_id: null,
            status: "approved",
            decision_reason: "Approved previously",
          });
          expect(byId.get(rejectedLegacyAId)).toMatchObject({
            posted_gift_id: null,
            status: "rejected",
            decision_reason: "Rejected previously",
          });
          expect(byId.get(postedRequestId)).toMatchObject({
            posted_gift_id: postedGiftId,
            status: "decision_pending",
            decided_at: null,
            decision_reason: null,
          });

          const tasksAfter = await readTasks();

          for (const id of [openTaskAId, inProgressTaskBId]) {
            const task = tasksAfter.get(id);
            expect(task?.status).toBe("dismissed");
            expect(task?.dismissed_at).not.toBeNull();
            expect(task?.dismissed_reason).toBe(EXPECTED_REASON);
          }

          for (const id of [
            completedTaskAId,
            postedTaskAId,
            unrelatedOpenTaskAId,
          ]) {
            expect(tasksAfter.get(id)).toEqual(tasksBefore.get(id));
          }

          const firstNoticePattern = new RegExp(
            `\\b${expectedRequests}\\b.*\\b${expectedTasks}\\b`,
          );

          expect(notices.some((line) => firstNoticePattern.test(line))).toBe(
            true,
          );

          notices.length = 0;
          await db.query(bodySql);
          expect(notices.some((line) => /\b0\b.*\b0\b/.test(line))).toBe(true);
        } finally {
          db.off("notice", onNotice);
        }
      }));
  },
);
