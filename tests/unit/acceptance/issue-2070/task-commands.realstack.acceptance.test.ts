import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  answerOf,
  command,
  alsoServesIn,
  missionaryIn,
  NEW_TASK,
  newTask,
  partnerOf,
  receipts,
  sendCommand,
  storedTasks,
} from "./task-commands-harness";
import type { Worker } from "./task-commands-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import {
  blockedBy,
  pidOf,
  twoSessions,
} from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const DAY = ["2026-12-23T08:00:00Z", "2026-12-24T08:00:00Z"];

const countsSchema = z.object({
  by_status: z.record(z.string(), z.number()),
  overdue: z.number(),
});

describe.skipIf(!ADMIN_URL)(
  "a missionary's task command takes effect once (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function receiptFor(who: Worker, key: string) {
      return await asCaller(
        db,
        who,
        "SELECT public.missionary_task_receipt($1, $2) AS receipt",
        [who.tenant, key],
      );
    }

    async function writtenBy<T>(run: () => Promise<T>) {
      const written = async () => {
        await role(db, null);

        return new Map(
          z
            .array(z.object({ name: z.string(), writes: z.coerce.number() }))
            .parse(
              (
                await db.query(
                  `SELECT schemaname || '.' || relname AS name, n_tup_ins + n_tup_upd + n_tup_del AS writes
                     FROM pg_stat_xact_all_tables
                    WHERE schemaname NOT IN ('auth', 'pg_catalog', 'pg_toast')`,
                )
              ).rows,
            )
            .map(({ name, writes }) => [name, writes]),
        );
      };

      const before = await written();
      await run();
      const after = await written();

      return [...after]
        .flatMap(([name, writes]) =>
          writes === (before.get(name) ?? 0) ? [] : [name],
        )
        .sort();
    }

    it("creates the caller's own task at version 1, whatever the request claims", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);

        const made = await command(db, one, {
          operation: "create",
          patch: {
            ...NEW_TASK,
            tenant_id: B.tenant,
            ministry_assignment_id: randomUUID(),
            missionary_id: randomUUID(),
            row_version: 9,
            meaning_revision: 9,
            deleted_at: "2026-01-01T00:00:00Z",
            completed_at: "2026-01-01T00:00:00Z",
          },
        });

        expect(made).toMatchObject({ outcome: "done", row_version: 1 });
        await expect(storedTasks(db, A.tenant)).resolves.toEqual([
          {
            id: made.task_id,
            title: "Call Ana",
            status: "not_started",
            donor_id: null,
            missionary_id: one.user,
            ministry_assignment_id: one.worker,
            row_version: 1,
            meaning_revision: 1,
            hidden: false,
            completed: false,
          },
        ]);
        await expect(storedTasks(db, B.tenant)).resolves.toEqual([]);
      }));

    it("answers a repeated command from its receipt and refuses the key for anything else", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const colleague = await missionaryIn(db, A);
        const key = randomUUID();
        const sent = { key, operation: "create", patch: NEW_TASK } as const;
        const first = await command(db, one, sent);
        await expect(command(db, one, sent)).resolves.toEqual(first);

        for (const [who, other] of [
          [one, { ...sent, patch: { ...NEW_TASK, title: "Call Ben" } }],
          [one, { ...sent, place: { before_id: null, after_id: null } }],
          [
            one,
            {
              key,
              operation: "delete",
              task: first.task_id,
              version: 1,
            },
          ],
          [colleague, sent],
        ] as const) {
          await expect(sendCommand(db, who, other)).resolves.toMatchObject({
            ok: false,
            code: "23505",
            hint: "task_command_key",
          });
        }

        await expect(storedTasks(db, A.tenant)).resolves.toHaveLength(1);
        await expect(receipts(db, A.tenant)).resolves.toHaveLength(1);
      }));

    it("keeps IDs, versions and a digest in a receipt, and no staff member reads it", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const donor = await partnerOf(db, one, "Nadia Private");
        const key = randomUUID();

        const made = await command(db, one, {
          key,
          operation: "create",
          patch: { ...NEW_TASK, donor_id: donor },
        });

        const [receipt] = await receipts(db, A.tenant);
        expect(receipt).toMatchObject({
          action: "missionary.task.create",
          actor_user_id: one.user,
          resource_id: made.task_id,
          idempotency_key: key,
          result_summary: { rowVersion: 1, meaningRevision: 1 },
        });
        expect(Object.keys(receipt?.command_payload ?? {})).toEqual(["sha256"]);
        expect(receipt?.whole).not.toMatch(/Ana|visit|Nadia/);
        expect(receipt?.whole).not.toContain(donor);

        const boss = await staff(db, A, "admin");

        const seen = await asCaller(
          db,
          boss,
          "SELECT count(*)::int AS n FROM public.crm_command_logs WHERE resource_type = 'missionary_task'",
        );

        expect(seen).toMatchObject({ ok: true, rows: [{ n: 0 }] });
      }));

    it("counts a change of meaning apart from a change of time, state or place", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const donor = await partnerOf(db, one, "Ana");
        const task = await newTask(db, one);
        const seen: number[][] = [];

        for (const [index, patch] of [
          { due_date: "2027-01-02T00:00:00Z" },
          { priority: "high" },
          { status: "in_progress" },
          { sort_key: 12 },
          { title: "Call Ana today" },
          { description: null },
          { task_type: "email" },
          { donor_id: donor },
          { title: "Call Ana today" },
        ].entries()) {
          await expect(
            command(db, one, {
              operation: "update",
              task,
              version: index + 1,
              patch,
            }),
          ).resolves.toMatchObject({
            outcome: "done",
            row_version: index + 2,
          });
          const [row] = await storedTasks(db, A.tenant);
          seen.push([row?.row_version ?? 0, row?.meaning_revision ?? 0]);
        }

        expect(seen).toEqual([
          [2, 1],
          [3, 1],
          [4, 1],
          [5, 1],
          [6, 2],
          [7, 3],
          [8, 4],
          [9, 5],
          [10, 5],
        ]);
      }));

    it("shows the present task instead of overwriting a newer version", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const task = await newTask(db, one);
        await command(db, one, {
          operation: "update",
          task,
          version: 1,
          patch: { title: "Newer" },
        });

        for (const late of [
          { operation: "update", patch: { title: "Older" } },
          { operation: "delete" },
        ] as const) {
          await expect(
            command(db, one, { ...late, task, version: 1 }),
          ).resolves.toMatchObject({
            outcome: "changed",
            row_version: 2,
            task: { title: "Newer", row_version: 2 },
          });
        }

        await expect(receipts(db, A.tenant)).resolves.toHaveLength(2);
        await expect(storedTasks(db, A.tenant)).resolves.toMatchObject([
          { title: "Newer", row_version: 2, hidden: false },
        ]);
      }));

    it("completes, reopens and defers with the database's time, each once", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const task = await newTask(db, one);

        const steps = [
          ["completed", { status: "completed", completed_at: "2001-01-01" }],
          ["edited", { title: "Called Ana" }],
          ["reopened", { status: "not_started" }],
          [
            "deferred",
            { status: "deferred", due_date: "2027-03-01T00:00:00Z" },
          ],
        ] as const;

        for (const [index, [label, patch]] of steps.entries()) {
          const sent = {
            key: randomUUID(),
            operation: "update",
            task,
            version: index + 1,
            patch,
          } as const;

          const first = await command(db, one, sent);
          await expect(command(db, one, sent), label).resolves.toEqual(first);
          expect(first.row_version, label).toBe(index + 2);

          const now = await db.query<{ now: Date }>("SELECT now()");
          const completed = first.task?.completed_at;
          expect(completed ? Date.parse(completed) : null, label).toBe(
            index < 2 ? now.rows[0]?.now.getTime() : null,
          );
        }

        expect(
          (await receipts(db, A.tenant)).map(({ action }) => action),
        ).toEqual(
          expect.arrayContaining([
            "missionary.task.create",
            "missionary.task.complete",
            "missionary.task.edit",
            "missionary.task.reopen",
            "missionary.task.defer",
          ]),
        );
        await expect(receipts(db, A.tenant)).resolves.toHaveLength(5);
      }));

    it("moves a task beside its new neighbours once", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const first = await newTask(db, one, { sort_key: 100 });
        const second = await newTask(db, one, { sort_key: 200 });
        const moving = await newTask(db, one, { sort_key: 300 });

        const sent = {
          key: randomUUID(),
          operation: "update",
          task: moving,
          version: 1,
          patch: { status: "not_started" },
          place: { before_id: first, after_id: second },
        } as const;

        const moved = await command(db, one, sent);
        expect(moved.task?.sort_key).toBe(150);
        await expect(command(db, one, sent)).resolves.toEqual(moved);
        expect(
          (await receipts(db, A.tenant)).filter(
            ({ action }) => action === "missionary.task.move",
          ),
        ).toHaveLength(1);

        await command(db, one, {
          operation: "delete",
          task: first,
          version: 1,
        });
        await expect(
          sendCommand(db, one, {
            operation: "update",
            task: second,
            version: 1,
            patch: { status: "not_started" },
            place: { before_id: first, after_id: null },
          }),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });
      }));

    it("hides a deleted task from every reader and every later command", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);

        const task = await newTask(db, one, {
          due_date: "2026-01-01T00:00:00Z",
          sort_key: 5000,
        });

        const gone = {
          key: randomUUID(),
          operation: "delete",
          task,
          version: 1,
        } as const;

        const deleted = await command(db, one, gone);
        expect(deleted).toEqual({
          outcome: "done",
          task_id: task,
          row_version: 2,
          task: null,
        });
        await expect(command(db, one, gone)).resolves.toEqual(deleted);

        for (const later of [
          { operation: "delete" },
          { operation: "update", patch: { title: "Back" } },
        ] as const) {
          for (const version of [1, 2]) {
            await expect(
              command(db, one, { ...later, task, version }),
            ).resolves.toEqual({ outcome: "not_found" });
          }
        }

        for (const operation of ["update", "delete"]) {
          await expect(
            asCaller(
              db,
              one,
              'SELECT id FROM public.write_missionary_task($1, $2, $3, \'{"title": "Back"}\')',
              [A.tenant, operation, task],
            ),
          ).resolves.toMatchObject({ ok: true, rows: [] });
        }

        const list = await asCaller(
          db,
          one,
          "SELECT id FROM public.missionary_own_tasks()",
        );

        expect(list).toMatchObject({ ok: true, rows: [] });

        for (const view of ["all", "overdue", "board"]) {
          const page = await asCaller(
            db,
            one,
            "SELECT public.missionary_task_page($1, $2, $3)::text AS page",
            [view, ...DAY],
          );

          expect(page.ok, page.message).toBe(true);
          expect(String(page.rows[0]?.page)).not.toContain(task);
        }

        const counted = await asCaller(
          db,
          one,
          "SELECT public.missionary_task_counts($1, $2) AS counts",
          DAY,
        );

        const counts = countsSchema.parse(counted.rows[0]?.counts);
        expect([...Object.values(counts.by_status), counts.overdue]).toEqual([
          0, 0, 0, 0, 0, 0,
        ]);

        const next = await asCaller(
          db,
          one,
          "SELECT public.missionary_task_sort_key('not_started') < 1000 AS near",
        );

        expect(next).toMatchObject({ ok: true, rows: [{ near: false }] });

        await role(db, null);

        for (const sql of [
          "SELECT id FROM public.missionary_owned_tasks($1, $2, $3)",
          "SELECT id FROM public.missionary_workspace_tasks($2, $3)",
        ]) {
          await role(db, "service_role");

          const parameters = sql.includes("$1")
            ? [one.user, one.tenant, one.assignment]
            : [one.tenant, one.assignment];

          const read = await db.query(
            sql.includes("$1")
              ? sql
              : sql.replace("$2", "$1").replace("$3", "$2"),
            parameters,
          );

          expect(read.rows).toEqual([]);
          await role(db, null);
        }

        await expect(storedTasks(db, A.tenant)).resolves.toMatchObject([
          { id: task, title: "Call Ana", hidden: true, row_version: 2 },
        ]);
      }));

    it("writes only the task and its receipt", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const donor = await partnerOf(db, one, "Ana");
        const task = await newTask(db, one, { donor_id: donor });

        for (const [index, change] of [
          { operation: "update", patch: { title: "Call" } },
          { operation: "update", patch: { status: "deferred" } },
          { operation: "update", patch: { status: "completed" } },
          { operation: "update", patch: { status: "not_started" } },
          { operation: "update", patch: { sort_key: 3 } },
          { operation: "delete" },
        ].entries()) {
          await expect(
            writtenBy(() =>
              command(db, one, {
                operation: change.operation === "delete" ? "delete" : "update",
                patch: change.patch,
                task,
                version: index + 1,
              }),
            ),
            JSON.stringify(change),
          ).resolves.toEqual([
            "public.crm_command_logs",
            "public.missionary_tasks",
          ]);
        }
      }));

    it("answers the same 'not found' for another ministry and another organization", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const owner = await missionaryIn(db, A);
        const colleague = await missionaryIn(db, A);
        const abroad = await missionaryIn(db, B);
        const key = randomUUID();

        const made = await command(db, owner, {
          key,
          operation: "create",
          patch: NEW_TASK,
        });

        for (const stranger of [colleague, abroad]) {
          for (const change of [
            { operation: "update", patch: { title: "Mine" } },
            { operation: "delete" },
          ] as const) {
            for (const version of [1, 7]) {
              await expect(
                command(db, stranger, {
                  ...change,
                  task: made.task_id,
                  version,
                }),
              ).resolves.toEqual({ outcome: "not_found" });
            }
          }

          await expect(receiptFor(stranger, key)).resolves.toMatchObject({
            ok: true,
            rows: [{ receipt: null }],
          });
        }

        await expect(
          sendCommand(
            db,
            { ...owner, tenant: B.tenant },
            { operation: "delete", task: made.task_id, version: 1 },
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });

        const theirs = await partnerOf(db, colleague, "Their partner");
        await expect(
          command(db, owner, {
            operation: "create",
            patch: { ...NEW_TASK, donor_id: theirs },
          }),
        ).resolves.toEqual({ outcome: "not_found" });
        await expect(storedTasks(db, A.tenant)).resolves.toHaveLength(1);
      }));

    it("keeps one person's tasks apart in the two organizations they serve", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const inA = await missionaryIn(db, A);
        const inB = await alsoServesIn(db, inA, B);
        const key = randomUUID();

        const made = await command(db, inA, {
          key,
          operation: "create",
          patch: NEW_TASK,
        });

        const listed = async (who: Worker) =>
          (
            await asCaller(
              db,
              who,
              "SELECT id FROM public.missionary_own_tasks()",
            )
          ).rows.map(({ id }) => id);

        await expect(listed(inA)).resolves.toEqual([made.task_id]);
        await expect(listed(inB)).resolves.toEqual([]);

        for (const change of [
          { operation: "update", patch: { title: "Elsewhere" } },
          { operation: "delete" },
        ] as const) {
          await expect(
            command(db, inB, { ...change, task: made.task_id, version: 1 }),
          ).resolves.toEqual({ outcome: "not_found" });
        }

        await expect(receiptFor(inB, key)).resolves.toMatchObject({
          ok: true,
          rows: [{ receipt: null }],
        });

        const second = await command(db, inB, {
          key,
          operation: "create",
          patch: NEW_TASK,
        });

        expect(second.task_id).not.toBe(made.task_id);
        await expect(storedTasks(db, A.tenant)).resolves.toMatchObject([
          { id: made.task_id, ministry_assignment_id: inA.worker },
        ]);
        await expect(storedTasks(db, B.tenant)).resolves.toMatchObject([
          { id: second.task_id, ministry_assignment_id: inB.worker },
        ]);
      }));

    it("tells a person whose membership ended nothing about the task", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);
        const key = randomUUID();
        const sent = { key, operation: "create", patch: NEW_TASK } as const;
        const made = await command(db, one, sent);
        await expect(receiptFor(one, key)).resolves.toMatchObject({
          ok: true,
          rows: [
            {
              receipt: {
                status: "succeeded",
                task_id: made.task_id,
                row_version: 1,
                task: { title: "Call Ana" },
              },
            },
          ],
        });

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [one.assignment],
        );

        for (const answer of [
          await sendCommand(db, one, sent),
          await receiptFor(one, key),
        ]) {
          expect(answer).toMatchObject({ ok: false, code: "42501" });
          expect(JSON.stringify(answer)).not.toMatch(/Ana|visit/);
          expect(JSON.stringify(answer)).not.toContain(made.task_id);
        }

        await expect(receipts(db, A.tenant)).resolves.toHaveLength(1);
      }));

    it("keeps the running release's write working: hidden, counted and timed by the database", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(db, A);

        const write = async (
          operation: string,
          task: string | null,
          patch: JsonObject = {},
        ) => {
          const answer = await asCaller(
            db,
            one,
            `SELECT id, completed_at = now() AS now, row_version
               FROM public.write_missionary_task($1, $2, $3, $4)`,
            [A.tenant, operation, task, JSON.stringify(patch)],
          );

          expect(answer.ok, answer.message).toBe(true);

          return answer.rows[0];
        };

        const made = await write("create", null, NEW_TASK);
        const id = z.string().parse(made?.id);
        expect(made).toMatchObject({ row_version: 1 });
        await expect(
          write("update", id, {
            status: "completed",
            completed_at: "2001-01-01T00:00:00Z",
          }),
        ).resolves.toEqual({ id, now: true, row_version: 2 });
        await expect(write("delete", id)).resolves.toMatchObject({
          id,
          row_version: 3,
        });
        await expect(storedTasks(db, A.tenant)).resolves.toMatchObject([
          { id, hidden: true, completed: true, row_version: 3 },
        ]);
      }));

    it("leaves the table closed to the browser and the service", async () => {
      const rights = await db.query(
        `SELECT r.name, p.name AS privilege
           FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(name)
          CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS p(name)
          WHERE has_table_privilege(r.name, 'public.missionary_tasks', p.name)`,
      );

      expect(rights.rows).toEqual([
        { name: "service_role", privilege: "SELECT" },
      ]);

      const callers = await db.query(
        `SELECT DISTINCT r.rolname
           FROM pg_proc AS p
          CROSS JOIN LATERAL aclexplode(p.proacl) AS a
           LEFT JOIN pg_roles AS r ON r.oid = a.grantee
          WHERE p.proname IN ('missionary_task_command', 'missionary_task_receipt')
            AND a.grantee <> p.proowner`,
      );

      expect(callers.rows).toEqual([{ rolname: "authenticated" }]);
    });

    it("two sessions, one key: one task, one receipt, equal answers", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, { A }) => {
        await db.query("BEGIN");
        const one = await missionaryIn(db, A);
        await role(db, null);
        await db.query("COMMIT");

        const sent = {
          key: randomUUID(),
          operation: "create",
          patch: NEW_TASK,
        } as const;

        const pid = await pidOf(s2);
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        const first = await sendCommand(s1, one, sent);
        const racing = sendCommand(s2, one, sent);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        const second = await racing;
        await s2.query("COMMIT");

        expect(answerOf(first).outcome).toBe("done");
        expect(answerOf(second)).toEqual(answerOf(first));
        await expect(storedTasks(db, A.tenant)).resolves.toHaveLength(1);
        await expect(receipts(db, A.tenant)).resolves.toHaveLength(1);
      }));

    it.each(["update", "delete"] as const)(
      "two sessions, one key, the same %s twice: one change, one receipt, equal answers",
      (operation) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, { A }) => {
          await db.query("BEGIN");
          const one = await missionaryIn(db, A);
          const task = await newTask(db, one);
          await role(db, null);
          await db.query("COMMIT");

          const sent = {
            key: randomUUID(),
            operation,
            task,
            version: 1,
            patch: operation === "update" ? { title: "Once" } : {},
          };

          const pid = await pidOf(s2);
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          const first = await sendCommand(s1, one, sent);
          const racing = sendCommand(s2, one, sent);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("COMMIT");
          const second = await racing;
          await s2.query("COMMIT");

          expect(answerOf(first).outcome).toBe("done");
          expect(answerOf(second)).toEqual(answerOf(first));
          await expect(storedTasks(db, A.tenant)).resolves.toMatchObject([
            { row_version: 2 },
          ]);
          await expect(receipts(db, A.tenant)).resolves.toHaveLength(2);
        }),
    );

    it("two sessions, one version: the first change stands and the second is told", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, { A }) => {
        await db.query("BEGIN");
        const one = await missionaryIn(db, A);
        const task = await newTask(db, one);
        await role(db, null);
        await db.query("COMMIT");

        const edit = (title: string) =>
          ({
            operation: "update",
            task,
            version: 1,
            patch: { title },
          }) as const;

        const pid = await pidOf(s2);
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        const first = await sendCommand(s1, one, edit("First"));
        const racing = sendCommand(s2, one, edit("Second"));
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        const second = await racing;
        await s2.query("COMMIT");

        expect(answerOf(first).outcome).toBe("done");
        expect(answerOf(second)).toMatchObject({
          outcome: "changed",
          row_version: 2,
          task: { title: "First" },
        });
        await expect(storedTasks(db, A.tenant)).resolves.toMatchObject([
          { title: "First", row_version: 2 },
        ]);
      }));

    it("two sessions, a move beside a delete: the task stays deleted and the move is told", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, { A }) => {
        await db.query("BEGIN");
        const one = await missionaryIn(db, A);
        const task = await newTask(db, one);
        await role(db, null);
        await db.query("COMMIT");

        const pid = await pidOf(s2);
        await s1.query("BEGIN");
        await s2.query("BEGIN");

        const deleted = await sendCommand(s1, one, {
          operation: "delete",
          task,
          version: 1,
        });

        const racing = sendCommand(s2, one, {
          operation: "update",
          task,
          version: 1,
          patch: { status: "waiting" },
          place: { before_id: null, after_id: null },
        });

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        const moved = await racing;
        await s2.query("COMMIT");

        expect(answerOf(deleted).outcome).toBe("done");
        expect(answerOf(moved)).toMatchObject({ outcome: "not_found" });
        await expect(storedTasks(db, A.tenant)).resolves.toMatchObject([
          { status: "not_started", row_version: 2 },
        ]);
      }));
  },
);
