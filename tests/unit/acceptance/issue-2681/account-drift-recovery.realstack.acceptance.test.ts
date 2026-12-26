import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  pidOf,
  replica,
  role,
  said,
  secondEntityBinding,
  seedTwoTenants,
  twoSessions,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

const RECONCILE = "SELECT public.reconcile_payment_account($1, $2::jsonb) AS r";

const OWNER = randomUUID();

const MATCHING = { closed: false, card_payments_status: "active" };

const DIFFERING = { closed: false, card_payments_status: "restricted" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3339 ISM-21f: a matching reading ends an untouched drift follow-up",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const snapshot = (side: Side, reading: JsonObject) =>
      JSON.stringify({ id: side.account, livemode: false, ...reading });

    async function anchorOf(side: Side) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND provider_account_id = $2 AND NOT livemode",
            [side.tenant, side.account],
          )
        ).rows[0],
      );
    }

    async function read(side: Side, reading: JsonObject) {
      const anchor = await anchorOf(side);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");

      const answer = readCommand(
        (await db.query(RECONCILE, [anchor, snapshot(side, reading)])).rows[0],
      );

      await role(db, null);

      return answer;
    }

    async function tasksOf(side: Side) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT t.id, t.status, t.completed_at IS NOT NULL AS ended,
                    array(SELECT l.metadata ->> 'observed' || ' over ' || (l.metadata ->> 'binding_status')
                            FROM public.mission_control_task_links AS l
                           WHERE l.task_id = t.id AND l.relationship = 'payment_account_drift') AS facts
               FROM public.mission_control_tasks AS t
              WHERE t.tenant_id = $1 AND t.issue_type = 'payment_account_drift'
              ORDER BY t.created_at, t.id`,
            [side.tenant],
          )
        ).rows,
      );
    }

    async function setBinding(side: Side, status: string) {
      await role(db, null);
      await db.query(
        `UPDATE public.payment_account_bindings
            SET status = $2,
                activated_at = CASE WHEN $2 = 'pending' THEN NULL ELSE activated_at END,
                restricted_at = CASE WHEN $2 = 'restricted' THEN pg_catalog.now() ELSE restricted_at END,
                disconnected_at = CASE WHEN $2 = 'disconnected' THEN pg_catalog.now() ELSE disconnected_at END
          WHERE id = $1`,
        [side.binding, status],
      );
    }

    async function editTask(task: unknown, change: string) {
      await role(db, null);
      expect(
        (
          await db.query(
            `UPDATE public.mission_control_tasks SET ${change} WHERE id = $1`,
            [task],
          )
        ).rowCount,
      ).toBe(1);
    }

    async function historyOf(task: unknown) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            `SELECT to_jsonb(t) - 'status' - 'completed_at' - 'updated_at' AS task,
                    (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id)
                       FROM public.mission_control_task_links AS l WHERE l.task_id = t.id) AS links
               FROM public.mission_control_tasks AS t WHERE t.id = $1`,
            [task],
          )
        ).rows[0],
      );
    }

    it("opens a new task for a mismatch that follows a matching reading, and keeps the first task's record", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const first = await read(A, DIFFERING);
        expect(first).toMatchObject({ outcome: "drift_flagged" });
        await expect(read(A, DIFFERING)).resolves.toMatchObject({
          outcome: "already_flagged",
          task_id: first.task_id,
        });
        await editTask(first.task_id, "created_at = now() - interval '1 day'");
        const history = await historyOf(first.task_id);

        await expect(read(A, MATCHING)).resolves.toMatchObject({
          outcome: "in_line",
          binding_status: "active",
        });
        await expect(historyOf(first.task_id)).resolves.toEqual(history);

        const second = await read(A, DIFFERING);
        expect(second).toMatchObject({ outcome: "drift_flagged" });
        expect(second.task_id).not.toBe(first.task_id);
        expect(
          (
            await db.query(
              `SELECT 1 FROM public.mission_control_tasks first_task, public.mission_control_tasks second_task
              WHERE first_task.id = $1 AND second_task.id = $2
                AND second_task.created_at > first_task.created_at`,
              [first.task_id, second.task_id],
            )
          ).rowCount,
        ).toBe(1);
        await expect(read(A, DIFFERING)).resolves.toMatchObject({
          outcome: "already_flagged",
          task_id: second.task_id,
        });
        await expect(tasksOf(A)).resolves.toEqual(
          expect.arrayContaining([
            {
              id: first.task_id,
              status: "completed",
              ended: true,
              facts: ["restricted over active"],
            },
            {
              id: second.task_id,
              status: "open",
              ended: false,
              facts: ["restricted over active"],
            },
          ]),
        );
        await expect(tasksOf(A)).resolves.toHaveLength(2);
      }));

    it("records the later mismatch's own facts after the binding catches up with the reading", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const first = await read(A, DIFFERING);
        await setBinding(A, "restricted");
        await expect(read(A, DIFFERING)).resolves.toMatchObject({
          outcome: "in_line",
          binding_status: "restricted",
        });

        const second = await read(A, MATCHING);
        expect(second).toMatchObject({
          outcome: "drift_flagged",
          observed: "active",
          binding_status: "restricted",
        });
        await expect(tasksOf(A)).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: first.task_id,
              status: "completed",
            }),
            expect.objectContaining({
              id: second.task_id,
              status: "open",
              facts: ["active over restricted"],
            }),
          ]),
        );
      }));

    it("changes neither the binding nor what staff see in Needs Attention", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const seen = async () => {
          await role(db, null);

          return readRow(
            (
              await db.query(
                `SELECT (SELECT to_jsonb(b) FROM public.payment_account_bindings AS b WHERE b.id = $2) AS binding,
                      (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.mission_control_attention_items AS a
                        WHERE a.tenant_id = $1) AS attention`,
                [A.tenant, A.binding],
              )
            ).rows[0],
          );
        };

        const before = await seen();
        await read(A, DIFFERING);
        await read(A, MATCHING);
        await expect(tasksOf(A)).resolves.toMatchObject([
          { status: "completed" },
        ]);
        await expect(seen()).resolves.toEqual(before);
      }));

    it("does not take a failed read for a recovery", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const drift = await read(A, DIFFERING);
        await expect(
          read(A, { ...MATCHING, read_failed: true }),
        ).resolves.toMatchObject({ outcome: "read_failed" });
        await expect(read(A, DIFFERING)).resolves.toMatchObject({
          outcome: "already_flagged",
          task_id: drift.task_id,
        });
        await expect(tasksOf(A)).resolves.toMatchObject([{ status: "open" }]);
      }));

    it.each(["pending", "restricted"])(
      "requires a known capability before completing drift on a %s binding",
      (status) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          await setBinding(A, status);
          const drift = await read(A, MATCHING);
          expect(drift.outcome).toBe("drift_flagged");

          for (const reading of [
            { closed: false, card_payments_status: null },
            { closed: false },
            { closed: false, card_payments_status: "unknown" },
          ]) {
            await expect(read(A, reading)).resolves.toMatchObject({
              outcome: "in_line",
            });
            await expect(tasksOf(A)).resolves.toMatchObject([
              { id: drift.task_id, status: "open", ended: false },
            ]);
          }

          await read(A, { closed: false, card_payments_status: status });
          await expect(tasksOf(A)).resolves.toMatchObject([
            { id: drift.task_id, status: "completed", ended: true },
          ]);
        }),
    );

    it("leaves a task assigned only to a queue open", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const drift = await read(A, DIFFERING);

        const queue = readRowId(
          (
            await db.query(
              `INSERT INTO public.mission_control_queues (tenant_id, key, name)
             VALUES ($1, 'review-drift', 'Review drift') RETURNING id`,
              [A.tenant],
            )
          ).rows[0],
        );

        await db.query(
          "UPDATE public.mission_control_tasks SET queue_id = $2 WHERE id = $1",
          [drift.task_id, queue],
        );
        await read(A, MATCHING);
        await expect(tasksOf(A)).resolves.toMatchObject([
          { id: drift.task_id, status: "open", ended: false },
        ]);
      }));

    it.each([
      ["in progress", "status = 'in_progress'"],
      ["assigned", `assignee_profile_id = '${OWNER}'`],
      ["opened by a person", "created_by_kind = 'human'"],
      ["of another kind", "issue_type = 'payment_account_restricted'"],
      ["dismissed", "status = 'dismissed', dismissed_at = pg_catalog.now()"],
    ])("leaves a task that is %s as it is", (_label, change) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        await replica(
          db,
          "INSERT INTO public.profiles (id, user_id, tenant_id, email) VALUES ($2, $2, $1, 'drift-owner@example.test')",
          [A.tenant, OWNER],
        );
        const drift = await read(A, DIFFERING);
        await editTask(drift.task_id, change);

        const row = async () =>
          readRow(
            (
              await db.query(
                "SELECT to_jsonb(t) AS task FROM public.mission_control_tasks AS t WHERE id = $1",
                [drift.task_id],
              )
            ).rows[0],
          );

        const before = await row();
        await expect(read(A, MATCHING)).resolves.toMatchObject({
          outcome: "in_line",
        });
        await expect(row()).resolves.toEqual(before);
      }),
    );

    it("ends only the follow-up of the account that was read", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        await read(A, DIFFERING);
        await read(B, DIFFERING);
        await read(A, MATCHING);
        await expect(tasksOf(A)).resolves.toMatchObject([
          { status: "completed" },
        ]);
        await expect(tasksOf(B)).resolves.toMatchObject([{ status: "open" }]);
      }));

    it("leaves the follow-up of the organization's other binding open", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const other = {
          ...A,
          entity: A.otherEntity,
          otherEntity: A.entity,
          ...(await secondEntityBinding(db, A)),
        };

        const drift = await read(A, DIFFERING);
        const otherDrift = await read(other, DIFFERING);
        await read(A, MATCHING);
        await expect(tasksOf(A)).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: drift.task_id, status: "completed" }),
            expect.objectContaining({ id: otherDrift.task_id, status: "open" }),
          ]),
        );
      }));

    it.each([
      ["lost access first", [{ access_lost: true }]],
      ["a closed account first", [{ closed: true }]],
      ["lost access after a mismatch", [DIFFERING, { access_lost: true }]],
      ["a closed account after a mismatch", [DIFFERING, { closed: true }]],
    ])("keeps the evidence of %s open", (_label, readings) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        for (const reading of readings) {
          await read(A, reading);
        }

        await expect(read(A, MATCHING)).resolves.toMatchObject({
          outcome: "in_line",
        });
        await expect(tasksOf(A)).resolves.toMatchObject([
          { status: "open", ended: false },
        ]);
      }),
    );

    it("keeps a closed account recorded before the loss marker covered it", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const drift = await read(A, { closed: true });
        await role(db, null);
        await db.query(
          `UPDATE public.mission_control_task_links
              SET metadata = metadata || '{"access_lost": false}' WHERE task_id = $1`,
          [drift.task_id],
        );
        await read(A, MATCHING);
        await expect(tasksOf(A)).resolves.toMatchObject([{ status: "open" }]);
      }));

    it("a loss after a recovery opens one task, which the ended account reuses", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        await read(A, DIFFERING);
        await read(A, MATCHING);
        const loss = await read(A, { access_lost: true });
        expect(loss).toMatchObject({
          outcome: "drift_flagged",
          observed: "disconnected",
        });
        await setBinding(A, "disconnected");
        await role(db, "service_role");

        const ended = readCommand(
          (
            await db.query(
              "SELECT public.ended_payment_comparison($1, NULL) AS r",
              [A.binding],
            )
          ).rows[0],
        );

        await role(db, null);
        expect(ended).toMatchObject({ outcome: "access_lost" });

        const open = await db.query(
          `SELECT t.id FROM public.mission_control_tasks AS t
            WHERE t.tenant_id = $1 AND t.status = 'open'
              AND t.issue_type IN ('payment_account_drift', 'ended_payment_access_lost')`,
          [A.tenant],
        );

        expect(open.rows).toEqual([{ id: loss.task_id }]);
      }));

    async function committedDrift(side: Side) {
      const anchor = await anchorOf(side);
      await db.query("SET ROLE service_role");

      const drift = readCommand(
        (await db.query(RECONCILE, [anchor, snapshot(side, DIFFERING)]))
          .rows[0],
      );

      await db.query("RESET ROLE");

      return { anchor, task: readText(drift.task_id) };
    }

    it("two sessions: staff who take the task while the reading waits keep it", () =>
      twoSessions(db, ADMIN_URL, async (staff, worker, fx) => {
        const { anchor, task } = await committedDrift(fx.A);
        const pid = await pidOf(worker);
        await staff.query("BEGIN");
        await staff.query(
          "UPDATE public.mission_control_tasks SET status = 'in_progress' WHERE id = $1",
          [task],
        );
        await worker.query("SET ROLE service_role");

        const reading = launch(worker, RECONCILE, [
          anchor,
          snapshot(fx.A, MATCHING),
        ]);

        const waited = await blockedBy(db, pid);
        await staff.query("COMMIT");
        const answer = await reading;
        expect({ waited, reading: said(answer) }).toEqual({
          waited: true,
          reading: "committed",
        });
        await expect(tasksOf(fx.A)).resolves.toMatchObject([
          { id: task, status: "in_progress", ended: false },
        ]);
      }));

    it("two sessions: a mismatch that waits for a matching reading opens its own task", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        const { anchor, task } = await committedDrift(fx.A);
        const pid = await pidOf(s2);
        await s1.query("SET ROLE service_role");
        await s2.query("SET ROLE service_role");
        await s1.query("BEGIN");
        await s1.query(RECONCILE, [anchor, snapshot(fx.A, MATCHING)]);

        const later = launch(s2, RECONCILE, [
          anchor,
          snapshot(fx.A, DIFFERING),
        ]);

        const waited = await blockedBy(db, pid);
        await s1.query("COMMIT");
        const answer = await later;
        expect(waited).toBe(true);
        expect(answer.ok && readRow(answer.rows[0]).r).toMatchObject({
          outcome: "drift_flagged",
        });
        await expect(tasksOf(fx.A)).resolves.toMatchObject([
          { id: task, status: "completed" },
          { status: "open" },
        ]);
      }));
  },
);
