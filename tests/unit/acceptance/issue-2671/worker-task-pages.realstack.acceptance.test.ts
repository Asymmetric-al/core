import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { missionaryOverPg, postgrestOverPg } from "./postgrest-over-pg";
import type { PostgrestCaller } from "./postgrest-over-pg";
import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import { mapMissionaryTask } from "../../../../packages/api/src/missionary-portal/model";
import { ANONYMOUS_DONOR_LABEL } from "../../../../packages/api/src/missionary-portal/redaction";
import { PATCH } from "../../../../packages/api/src/missionary-portal/task";
import {
  GET,
  POST,
} from "../../../../packages/api/src/missionary-portal/tasks";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MIGRATION =
  "supabase/migrations/20270339010000_al2671_missionary_task_pages.sql";

const PAGE =
  "public.missionary_task_page(text,timestamptz,timestamptz,text,text,text,uuid,text,jsonb,integer)";

const COUNTS = "public.missionary_task_counts(timestamptz,timestamptz,uuid)";

const SORT_KEY = "public.missionary_task_sort_key(text,uuid,uuid,uuid)";
const RESPONSE_LIMIT = 2_000_000;
const DAY = { start: "2026-12-23T08:00:00Z", end: "2026-12-24T08:00:00Z" };

const cursorSchema = z.object({
  done: z.boolean(),
  sort: z.number(),
  created: z.string(),
  id: z.string(),
});

const cardSchema = z.object({
  id: z.string(),
  donor_id: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  description_cut: z.boolean(),
  task_type: z.string(),
  status: z.string(),
  priority: z.string(),
  sort_key: z.number(),
  due_date: z.string().nullable(),
  completed_at: z.string().nullable(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
  row_version: z.number(),
  donor_named: z.boolean(),
  donor_name: z.string().nullable(),
  donor_email: z.string().nullable(),
  donor_avatar_url: z.string().nullable(),
});

const pageSchema = z.object({
  tasks: z.array(cardSchema),
  next: cursorSchema.nullable(),
});

const columnSchema = pageSchema.extend({ total: z.number() });

const boardSchema = z.object({
  columns: z.object({
    not_started: columnSchema,
    in_progress: columnSchema,
    waiting: columnSchema,
    completed: columnSchema,
  }),
  deferred: z.number(),
});

const countsSchema = z.object({
  by_status: z.object({
    not_started: z.number(),
    in_progress: z.number(),
    waiting: z.number(),
    completed: z.number(),
    deferred: z.number(),
  }),
  overdue: z.number(),
  due_today: z.number(),
  oldest_overdue: z
    .object({ id: z.string(), title: z.string(), due_date: z.string() })
    .nullable(),
});

const routeTaskSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  description: z.string().nullable(),
  sort_key: z.number(),
});

const routePageSchema = z.object({
  tasks: z.array(routeTaskSchema),
  next: z.string().nullable(),
});

type Worker = PostgrestCaller & { worker: string };

type NewTask = {
  id?: string;
  title?: string;
  description?: string | null;
  donor?: string | null;
  type?: string | null;
  status?: string | null;
  priority?: string | null;
  sort?: number | null;
  due?: string | null;
  created?: string | null;
};

type PageArguments = {
  p_view?: string | null;
  p_day_start?: string;
  p_day_end?: string;
  p_status?: string;
  p_type?: string;
  p_priority?: string;
  p_donor_id?: string;
  p_search?: string;
  p_after?: unknown;
  p_limit?: number;
};

const CASTS = new Map([
  ["p_day_start", "timestamptz"],
  ["p_day_end", "timestamptz"],
  ["p_donor_id", "uuid"],
  ["p_after", "jsonb"],
  ["p_limit", "integer"],
]);

describe.skipIf(!ADMIN_URL)(
  "a missionary's tasks are read one page at a time (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function missionaryIn(side: Side): Promise<Worker> {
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

    async function partnerOf(
      owner: Worker,
      name: string,
      options: {
        anonymous?: boolean | null;
        restricted?: boolean;
        email?: string;
        picture?: string;
      } = {},
    ) {
      await role(db, null);
      const { anonymous = false } = options;

      const id = readRowId(
        (
          await db.query(
            `INSERT INTO public.donors
               (tenant_id, party_id, name, email, avatar_url, ministry_assignment_id, giving_preferences)
             VALUES ($1, public.donor_party_for_insert($1, NULL, $2, NULL), $2, $3, $4, $5, $6)
             RETURNING id`,
            [
              owner.tenant,
              name,
              options.email ?? `${randomUUID()}@task-pages.test`,
              options.picture ?? null,
              owner.worker,
              anonymous === null
                ? "{}"
                : JSON.stringify({ defaultAnonymousToRecipient: anonymous }),
            ],
          )
        ).rows[0],
      );

      if (options.restricted) {
        await db.query(
          `UPDATE public.parties
              SET security_level = 'restricted',
                  security_level_source = 'manual',
                  public_alias = 'A partner in the field'
            WHERE id = (SELECT party_id FROM public.donors WHERE id = $1)`,
          [id],
        );
      }

      return id;
    }

    async function addTasks(owner: Worker, tasks: NewTask[]) {
      await role(db, null);

      const rows = tasks.map((task, index) => ({
        id: task.id ?? randomUUID(),
        title: task.title ?? `Task ${index + 1}`,
        description: task.description ?? null,
        donor_id: task.donor ?? null,
        task_type: task.type === undefined ? "to_do" : task.type,
        status: task.status === undefined ? "not_started" : task.status,
        priority: task.priority === undefined ? "none" : task.priority,
        sort_key: task.sort === undefined ? (index + 1) * 100 : task.sort,
        due_date: task.due ?? null,
        created_at:
          task.created === undefined ? "2026-12-01T00:00:00Z" : task.created,
      }));

      await db.query(
        `INSERT INTO public.missionary_tasks
           (id, tenant_id, ministry_assignment_id, donor_id, title, description, task_type,
            status, priority, sort_key, due_date, created_at, updated_at)
         SELECT r.id, $1, $2, r.donor_id, r.title, r.description, r.task_type,
                r.status, r.priority, r.sort_key, r.due_date, r.created_at, r.created_at
           FROM jsonb_to_recordset($3::jsonb) AS r(
             id uuid, donor_id uuid, title text, description text, task_type text, status text,
             priority text, sort_key double precision, due_date timestamptz, created_at timestamptz)`,
        [owner.tenant, owner.worker, JSON.stringify(rows)],
      );

      return rows.map((row) => row.id);
    }

    async function pageAttempt(who: PostgrestCaller, args: PageArguments = {}) {
      const entries = Object.entries(args);

      return await asCaller(
        db,
        who,
        `SELECT public.missionary_task_page(${entries
          .map(
            ([name], index) =>
              `${name} => $${index + 1}::${CASTS.get(name) ?? "text"}`,
          )
          .join(", ")}) AS page`,
        entries.map(([name, value]) =>
          name === "p_after" ? JSON.stringify(value) : value,
        ),
      );
    }

    async function pageText(who: PostgrestCaller, args: PageArguments = {}) {
      const answer = await pageAttempt(who, args);
      expect(answer.ok, answer.message).toBe(true);

      return JSON.stringify(answer.rows[0]?.page);
    }

    async function pageOf(who: PostgrestCaller, args: PageArguments = {}) {
      return pageSchema.parse(JSON.parse(await pageText(who, args)));
    }

    async function boardOf(who: PostgrestCaller, args: PageArguments = {}) {
      return boardSchema.parse(
        JSON.parse(await pageText(who, { ...args, p_view: "board" })),
      );
    }

    async function everyPage(
      who: PostgrestCaller,
      args: PageArguments,
      between?: (page: number) => Promise<void>,
    ) {
      const tasks: z.infer<typeof cardSchema>[] = [];
      let after: z.infer<typeof cursorSchema> | null = null;
      let pages = 0;

      do {
        const page: z.infer<typeof pageSchema> = await pageOf(
          who,
          after ? { ...args, p_after: after } : args,
        );

        tasks.push(...page.tasks);
        after = page.next;
        pages += 1;
        await between?.(pages);
      } while (after && pages < 200);

      return { tasks, pages };
    }

    async function countsOf(who: PostgrestCaller, donor?: string) {
      const answer = await asCaller(
        db,
        who,
        "SELECT public.missionary_task_counts($1, $2, $3) AS counts",
        [DAY.start, DAY.end, donor ?? null],
      );

      expect(answer.ok, answer.message).toBe(true);

      return countsSchema.parse(answer.rows[0]?.counts);
    }

    async function sortKey(
      who: PostgrestCaller,
      status: string | null,
      place: { task?: string; before?: string; after?: string } = {},
    ) {
      return await asCaller(
        db,
        who,
        "SELECT public.missionary_task_sort_key($1, $2, $3, $4) AS key",
        [status, place.task ?? null, place.before ?? null, place.after ?? null],
      );
    }

    async function keyOf(...args: Parameters<typeof sortKey>) {
      const answer = await sortKey(...args);
      expect(answer.ok, answer.message).toBe(true);

      return z.number().parse(answer.rows[0]?.key);
    }

    function serve(owner: Worker, seen: URL[] = []) {
      missionaryOverPg(
        owner,
        postgrestOverPg({ db, caller: owner, maxRows: 1000, seen }),
        "caller-token",
      );
    }

    function routeRequest(
      owner: Worker,
      path: string,
      init?: { method: string; body: unknown },
    ) {
      return new NextRequest(`http://localhost:4000/api/missionary/${path}`, {
        method: init?.method ?? "GET",
        headers: {
          authorization: "Bearer caller-token",
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
          "x-asym-role-class": "missionary",
          "x-asym-tenant": owner.tenant,
          "x-asym-assignment": owner.assignment,
        },
        body: init ? JSON.stringify(init.body) : undefined,
      });
    }

    async function getTasks(owner: Worker, query: string) {
      const response = await GET(routeRequest(owner, `tasks?${query}`));
      const text = await response.text();
      expect(response.status, text).toBe(200);

      return text;
    }

    it("pages 1,201 tasks through the route: each task once, in the order the list had", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const statuses = ["not_started", "completed", "in_progress", "pending"];

        await addTasks(
          one,
          Array.from({ length: 1201 }, (_, index) => ({
            title: `Mine ${index}`,
            status: statuses[index % statuses.length],
            sort: index % 3 === 0 ? 500 : (index * 37) % 1000,
            created: new Date(
              Date.UTC(2026, 5, 1) + (index % 40) * 1000,
            ).toISOString(),
          })),
        );
        await addTasks(await missionaryIn(A), [{ title: "Same organization" }]);
        await addTasks(await missionaryIn(B), [
          { title: "Other organization" },
        ]);
        serve(one);

        const before = z
          .object({ tasks: z.array(routeTaskSchema) })
          .parse(JSON.parse(await getTasks(one, "")))
          .tasks.toSorted(
            (left, right) =>
              Number(left.status === "completed") -
                Number(right.status === "completed") ||
              left.sort_key - right.sort_key,
          );

        const paged: z.infer<typeof routeTaskSchema>[] = [];
        let cursor: string | null = null;
        let pages = 0;

        do {
          const page: z.infer<typeof routePageSchema> = routePageSchema.parse(
            JSON.parse(
              await getTasks(
                one,
                `view=all&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
              ),
            ),
          );

          expect(page.tasks.length).toBeLessThanOrEqual(100);
          paged.push(...page.tasks);
          cursor = page.next;
          pages += 1;
        } while (cursor && pages < 50);

        expect(before).toHaveLength(1201);
        expect(pages).toBe(13);
        expect(paged.map((task) => task.id)).toEqual(
          before.map((task) => task.id),
        );
      }));

    it("answers 100 of 1,000 tasks of 2,000 Thai characters each in less than 2 MB, with every character", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const thai = "ติดตามผลกับผู้สนับสนุนเดือนนี้".repeat(80).slice(0, 2000);

        await addTasks(
          one,
          Array.from({ length: 1000 }, () => ({ description: thai })),
        );
        serve(one);
        const text = await getTasks(one, "view=all&limit=100");
        expect(Buffer.byteLength(text)).toBeLessThan(RESPONSE_LIMIT);
        const { tasks, next } = routePageSchema.parse(JSON.parse(text));
        expect(tasks).toHaveLength(100);
        expect(next).not.toBeNull();
        expect(new Set(tasks.map((task) => task.description))).toEqual(
          new Set([thai]),
        );
      }));

    it("keeps the worst 100 tasks the columns can hold under 2 MB by cutting each text, and says a description was cut", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const worst = "\u0001";

        const partner = await partnerOf(one, worst.repeat(5000), {
          email: worst.repeat(5000),
          picture: worst.repeat(2048),
        });

        await addTasks(
          one,
          Array.from({ length: 101 }, () => ({
            title: worst.repeat(5000),
            description: worst.repeat(50_000),
            donor: partner,
          })),
        );

        const raw = await pageText(one, { p_view: "all", p_limit: 5000 });
        const { tasks } = pageSchema.parse(JSON.parse(raw));
        expect(Buffer.byteLength(raw)).toBeLessThan(RESPONSE_LIMIT);
        expect(tasks).toHaveLength(100);
        expect(tasks[0]).toMatchObject({
          title: worst.repeat(240),
          description: worst.repeat(2000),
          description_cut: true,
          donor_name: worst.repeat(240),
          donor_email: worst.repeat(320),
          donor_avatar_url: null,
        });

        serve(one);
        expect(
          Buffer.byteLength(await getTasks(one, "view=all&limit=100")),
        ).toBeLessThan(RESPONSE_LIMIT);
        const board = await pageText(one, { p_view: "board" });
        expect(Buffer.byteLength(board)).toBeLessThan(RESPONSE_LIMIT / 2);
      }));

    it("leaves texts at the limits whole and keeps a picture address of 2,048 characters, not of 2,049", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);

        const address = (length: number) =>
          "https://pictures.test/".padEnd(length, "a");

        const [kept, dropped] = [
          await partnerOf(one, "Kept", { picture: address(2048) }),
          await partnerOf(one, "Dropped", { picture: address(2049) }),
        ];

        await addTasks(one, [
          {
            description: "é".repeat(2000),
            title: "t".repeat(240),
            donor: kept,
          },
          {
            description: "é".repeat(2001),
            title: "t".repeat(241),
            donor: dropped,
          },
          { description: null },
        ]);

        const { tasks } = await pageOf(one);
        expect(
          tasks.map((task) => [
            task.description?.length ?? null,
            task.description_cut,
            task.title.length,
            task.donor_avatar_url?.length ?? null,
          ]),
        ).toEqual([
          [2000, false, 240, 2048],
          [2000, true, 240, null],
          [null, false, 6, null],
        ]);
      }));

    it("keeps the stored description when a cut task is saved without it", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const whole = `${"a".repeat(3000)} the end`;

        const [id = ""] = await addTasks(one, [
          { title: "Before", description: whole },
        ]);

        serve(one);

        const response = await PATCH(
          routeRequest(one, `tasks/${id}`, {
            method: "PATCH",
            body: { title: "After", priority: "high", expectedVersion: 1 },
          }),
          { params: Promise.resolve({ taskId: id }) },
        );

        expect(response.status, await response.text()).toBe(200);
        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT title, description FROM public.missionary_tasks WHERE id = $1",
              [id],
            )
          ).rows,
        ).toEqual([{ title: "After", description: whole }]);
      }));

    it("goes through equal keys, times inside one millisecond, and rows with no key or time", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);

        const id = (n: number) =>
          `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

        const sameMillisecond = (micros: number) =>
          `2026-12-01T10:00:00.123${String(micros).padStart(3, "0")}Z`;

        await addTasks(one, [
          { id: id(1), sort: -5 },
          { id: id(2), sort: null, created: sameMillisecond(400) },
          { id: id(3), sort: 0, created: sameMillisecond(900) },
          { id: id(4), sort: 0, created: sameMillisecond(100) },
          { id: id(5), sort: null, created: sameMillisecond(100) },
          { id: id(6), sort: 0, created: null },
          { id: id(7), sort: null, created: null },
          { id: id(8), sort: 0.1 + 0.2, created: sameMillisecond(1) },
          { id: id(9), sort: 0.1 + 0.2, created: sameMillisecond(1) },
          { id: id(10), sort: 7 },
          { id: id(11), sort: -9, status: "completed" },
          { id: id(12), sort: null, status: "completed", created: null },
        ]);

        const expected = [1, 3, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(id);

        for (const p_limit of [1, 2, 3, 5]) {
          const { tasks } = await everyPage(one, { p_view: "all", p_limit });
          expect(tasks.map((task) => task.id)).toEqual(expected);
        }

        serve(one);
        const routed: string[] = [];
        let cursor: string | null = null;

        do {
          const page: z.infer<typeof routePageSchema> = routePageSchema.parse(
            JSON.parse(
              await getTasks(
                one,
                `view=all&limit=1${cursor ? `&cursor=${cursor}` : ""}`,
              ),
            ),
          );

          routed.push(...page.tasks.map((task) => task.id));
          cursor = page.next;
        } while (cursor && routed.length < 30);

        expect(routed).toEqual(expected);
      }));

    it("neither skips nor repeats a task when others are added and deleted between pages", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);

        const ids = await addTasks(
          one,
          Array.from({ length: 30 }, () => ({})),
        );

        const { tasks } = await everyPage(
          one,
          { p_view: "all", p_limit: 10 },
          async (page) => {
            if (page === 1) {
              await addTasks(one, [{ sort: 1 }, { sort: 2 }]);
              await db.query(
                "DELETE FROM public.missionary_tasks WHERE id = ANY ($1::uuid[])",
                [[ids[0], ids[9]]],
              );
            }
          },
        );

        expect(tasks.map((task) => task.id)).toEqual(ids);
      }));

    it("reads every stored status, type and priority as mapMissionaryTask does", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);

        const words = [
          "not_started",
          "in_progress",
          "waiting",
          "completed",
          "deferred",
          "pending",
          "cancelled",
          "canceled",
          "call",
          "email",
          "to_do",
          "follow_up",
          "thank_you",
          "meeting",
          "none",
          "low",
          "medium",
          "high",
          "urgent",
          "done",
          "İn_progress",
        ];

        const spaces =
          " \t\n\u000B\f\r\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF";

        const stored: (string | null)[] = [
          null,
          "",
          " ",
          ...words.flatMap((word) => [
            word,
            word.toUpperCase(),
            `${word[0]?.toUpperCase()}${word.slice(1)}`,
            ` ${word}\t`,
            word.replace("k", "\u212A"),
            word.replace("_", " "),
            `${word}\u200B`,
            `\u0085${word}`,
          ]),
          ...Array.from({ length: spaces.length }, (_, index) =>
            spaces.charAt(index),
          ).flatMap((space) => [
            `${space}completed${space}`,
            `${space}thank_you`,
            `urgent${space}`,
          ]),
        ];

        const rows = stored.map((value) => ({
          id: randomUUID(),
          type: value,
          status: value,
          priority: value,
        }));

        await addTasks(one, rows);
        const { tasks } = await everyPage(one, { p_view: "all", p_limit: 100 });
        const answered = new Map(tasks.map((task) => [task.id, task]));

        expect(answered.size).toBe(stored.length);

        for (const row of rows) {
          const mapped = mapMissionaryTask({
            id: row.id,
            donor_id: null,
            title: "",
            description: null,
            task_type: row.type,
            status: row.status,
            priority: row.priority,
            sort_key: null,
            due_date: null,
            completed_at: null,
            created_at: "",
            updated_at: "",
          });

          const task = answered.get(row.id);
          expect(
            [task?.task_type, task?.status, task?.priority],
            JSON.stringify(row.type),
          ).toEqual([mapped.task_type, mapped.status, mapped.priority]);
        }
      }));

    it("shares one meaning of open, overdue and due today between the views and the counts", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const early = "2026-12-20T08:00:00Z";
        const lastMoment = "2026-12-23T07:59:59.999999Z";

        await addTasks(one, [
          { title: "late", due: lastMoment, status: "pending" },
          { title: "latest", due: early, status: "in_progress", sort: 9000 },
          {
            title: "late and waiting",
            due: early,
            status: "waiting",
            sort: 8000,
          },
          { title: "late but done", due: early, status: "completed" },
          { title: "late but deferred", due: early, status: "deferred" },
          { title: "late but cancelled", due: early, status: "cancelled" },
          { title: "today at the start", due: DAY.start },
          { title: "today and done", due: DAY.start, status: "completed" },
          { title: "today and deferred", due: DAY.start, status: "deferred" },
          { title: "tomorrow", due: DAY.end },
          { title: "no date" },
        ]);

        const day = { p_day_start: DAY.start, p_day_end: DAY.end };

        const titles = async (p_view: string) =>
          (await pageOf(one, { p_view, ...day })).tasks.map(
            (task) => task.title,
          );

        await expect(titles("overdue")).resolves.toEqual([
          "late",
          "late and waiting",
          "latest",
        ]);
        await expect(titles("today")).resolves.toEqual(["today at the start"]);
        await expect(titles("open")).resolves.toEqual([
          "late",
          "today at the start",
          "tomorrow",
          "no date",
          "late and waiting",
          "latest",
        ]);
        await expect(titles("completed")).resolves.toEqual([
          "late but done",
          "today and done",
        ]);
        await expect(titles("deferred")).resolves.toEqual([
          "late but deferred",
          "late but cancelled",
          "today and deferred",
        ]);
        await expect(titles("all")).resolves.toHaveLength(11);

        const counts = await countsOf(one);
        expect(counts).toMatchObject({
          by_status: {
            not_started: 4,
            in_progress: 1,
            waiting: 1,
            completed: 2,
            deferred: 3,
          },
          overdue: 3,
          due_today: 1,
          oldest_overdue: { title: "late and waiting" },
        });
      }));

    it("counts and shows late tasks that stand behind 105 closed ones, and names the oldest", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        await addTasks(one, [
          ...Array.from({ length: 105 }, (_, index) => ({
            title: `Closed ${index}`,
            status: index % 2 === 0 ? "completed" : "deferred",
            due: "2026-11-01T09:00:00Z",
          })),
          { title: "Late", due: "2026-12-20T09:00:00Z", sort: 90_000 },
          { title: "Latest", due: "2026-12-10T09:00:00Z", sort: 90_100 },
        ]);

        const open = await pageOf(one, { p_view: "open", p_limit: 100 });
        expect(open.tasks.map(({ title }) => title)).toEqual([
          "Late",
          "Latest",
        ]);
        await expect(countsOf(one)).resolves.toMatchObject({
          overdue: 2,
          oldest_overdue: { title: "Latest" },
        });
      }));

    it("filters by status, type, priority and partner, and an unknown value matches nothing", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const partner = await partnerOf(one, "Somchai");

        await addTasks(one, [
          { title: "a", type: "call", priority: "urgent", donor: partner },
          { title: "b", type: "nonsense", priority: "high", status: "waiting" },
          { title: "c", type: "call", priority: null, status: "completed" },
        ]);

        const titles = async (args: PageArguments) =>
          (await pageOf(one, { p_view: "all", ...args })).tasks
            .map((task) => task.title)
            .join("");

        await expect(titles({ p_type: "call" })).resolves.toBe("ac");
        await expect(titles({ p_type: "to_do" })).resolves.toBe("b");
        await expect(titles({ p_priority: "high" })).resolves.toBe("ab");
        await expect(titles({ p_priority: "none" })).resolves.toBe("c");
        await expect(titles({ p_status: "waiting" })).resolves.toBe("b");
        await expect(
          titles({ p_type: "call", p_status: "completed" }),
        ).resolves.toBe("c");
        await expect(titles({ p_donor_id: partner })).resolves.toBe("a");
        await expect(titles({ p_status: "nonsense" })).resolves.toBe("");
        await expect(countsOf(one, partner)).resolves.toMatchObject({
          by_status: { not_started: 1, waiting: 0, completed: 0 },
        });
      }));

    it("answers the board as 25 cards a column with the column's own count, and each column goes on as a list", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);

        await addTasks(one, [
          ...Array.from({ length: 60 }, (_, n) => ({ title: `todo ${n}` })),
          ...Array.from({ length: 25 }, () => ({ status: "waiting" })),
          ...Array.from({ length: 26 }, () => ({ status: "completed" })),
          ...Array.from({ length: 30 }, () => ({ status: "deferred" })),
        ]);

        const board = await boardOf(one, { p_limit: 100 });

        const answered = Object.entries(board.columns).map(
          ([status, column]) => [
            status,
            column.tasks.length,
            column.total,
            column.next !== null,
          ],
        );

        expect(answered).toEqual(
          expect.arrayContaining([
            ["completed", 25, 26, true],
            ["in_progress", 0, 0, false],
            ["not_started", 25, 60, true],
            ["waiting", 25, 25, false],
          ]),
        );
        expect(answered).toHaveLength(4);
        expect(board.deferred).toBe(30);

        const column = board.columns.not_started;

        const rest = await pageOf(one, {
          p_view: "all",
          p_status: "not_started",
          p_after: column.next,
          p_limit: 100,
        });

        expect(
          [...column.tasks, ...rest.tasks].map((task) => task.title),
        ).toEqual(Array.from({ length: 60 }, (_, n) => `todo ${n}`));
        expect(rest.next).toBeNull();

        const found = await boardOf(one, { p_search: "TODO 5" });
        expect(found.columns.not_started.total).toBe(11);
        expect(found.columns.waiting.total).toBe(0);
        expect(found.deferred).toBe(0);
      }));

    it("searches titles, whole descriptions and named partners literally and without regard to case", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);

        await addTasks(one, [
          { title: "Raise 50% of support" },
          { title: "Raise 500 of support" },
          { title: "file_name" },
          { title: "fileXname" },
          { title: "back\\slash" },
          { title: "Élan", description: `${"x".repeat(4000)} needle` },
          { title: "partner", donor: await partnerOf(one, "Søren Ågård") },
          { title: "nameless", donor: await partnerOf(one, "") },
        ]);

        const titles = async (p_search: string) =>
          (await pageOf(one, { p_view: "all", p_search })).tasks.map(
            (task) => task.title,
          );

        await expect(titles("50%")).resolves.toEqual(["Raise 50% of support"]);
        await expect(titles("FILE_NAME")).resolves.toEqual(["file_name"]);
        await expect(titles("%")).resolves.toEqual(["Raise 50% of support"]);
        await expect(titles("k\\s")).resolves.toEqual(["back\\slash"]);
        await expect(titles("NEEDLE")).resolves.toEqual(["Élan"]);
        await expect(titles("éLAN")).resolves.toEqual(["Élan"]);
        await expect(titles("sØREN å")).resolves.toEqual(["partner"]);
        await expect(titles("donor")).resolves.toEqual(["nameless"]);
        await expect(titles("")).resolves.toHaveLength(8);
        await expect(titles("raise  50")).resolves.toEqual([]);
      }));

    it("finds a title, a description and a named partner with or without accents, however they were stored or typed (FR-76)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const bengali = "\u099C\u09DF \u09B0\u09BE\u09DF";
        const korean = "\uAC01\uD558";

        await addTasks(one, [
          { title: "Élan" },
          { title: "elan plain" },
          { title: "E\u0301lan apart" },
          {
            title: "described",
            description: `${"x".repeat(4000)} Fundación Quiñones`,
          },
          { title: "partner", donor: await partnerOf(one, "Søren Ågård") },
          {
            title: "plain partner",
            donor: await partnerOf(one, "Soren Agard"),
          },
          { title: bengali },
          { title: "Йовков" },
          { title: "Иовков" },
          { title: korean.normalize("NFD") },
          { title: "가하" },
        ]);

        for (const someoneElse of [
          await missionaryIn(A),
          await missionaryIn(B),
        ]) {
          await addTasks(someoneElse, [
            { title: "Élan of another worker" },
            {
              title: "elan partner",
              donor: await partnerOf(someoneElse, "Søren Ågård"),
            },
          ]);
        }

        const titles = async (p_search: string) =>
          (await pageOf(one, { p_view: "all", p_search })).tasks.map(
            (task) => task.title,
          );

        for (const typed of ["elan", "ÉLAN", "e\u0301lan"]) {
          await expect(titles(typed), typed).resolves.toEqual([
            "Élan",
            "elan plain",
            "E\u0301lan apart",
          ]);
        }

        for (const typed of ["fundacion quinones", "FUNDACIÓN QUIÑONES"]) {
          await expect(titles(typed), typed).resolves.toEqual(["described"]);
        }

        for (const typed of ["soren agard", "Søren Ågård", "SØREN A\u030Ag"]) {
          await expect(titles(typed), typed).resolves.toEqual([
            "partner",
            "plain partner",
          ]);
        }

        for (const form of ["NFC", "NFD"]) {
          await expect(
            titles(bengali.normalize(form)),
            `Bengali, ${form}`,
          ).resolves.toEqual([bengali]);
          await expect(
            titles(korean.normalize(form)),
            `Korean, ${form}`,
          ).resolves.toEqual([korean.normalize("NFD")]);
          await expect(
            titles("йовков".normalize(form)),
            `Cyrillic, ${form}`,
          ).resolves.toEqual(["Йовков"]);
        }

        await expect(titles("иовков")).resolves.toEqual(["Иовков"]);
        await expect(titles("el.n")).resolves.toEqual([]);
        await expect(titles(" elan")).resolves.toEqual([]);
      }));

    it("counts, pages and deletes the same tasks a search without accents finds (FR-76)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);

        await addTasks(
          one,
          Array.from({ length: 20 }, (_, n) => ({
            title: `other ${n}`,
            sort: n,
          })),
        );

        const found = await addTasks(
          one,
          Array.from({ length: 63 }, (_, n) => ({
            title: `Tódo ${n}`,
            sort: 1000 + n,
          })),
        );

        await addTasks(one, [
          { title: "Tódo waiting", status: "waiting" },
          { title: "Tódo later", status: "deferred" },
        ]);
        await role(db, null);
        await db.query(
          "UPDATE public.missionary_tasks SET deleted_at = now() WHERE id = ANY ($1::uuid[])",
          [found.slice(60)],
        );

        const expected = Array.from({ length: 60 }, (_, n) => `Tódo ${n}`);
        const board = await boardOf(one, { p_search: "todo" });
        const column = board.columns.not_started;
        expect(column.tasks).toHaveLength(25);
        expect(column.total).toBe(60);
        expect(board.columns.waiting.total).toBe(1);
        expect(board.columns.completed.total).toBe(0);
        expect(board.deferred).toBe(1);

        const rest = await pageOf(one, {
          p_view: "all",
          p_status: "not_started",
          p_search: "todo",
          p_after: column.next,
          p_limit: 100,
        });

        expect(rest.next).toBeNull();
        expect(
          [...column.tasks, ...rest.tasks].map((task) => task.title),
        ).toEqual(expected);

        const { tasks, pages } = await everyPage(one, {
          p_view: "all",
          p_status: "not_started",
          p_search: "TODO",
          p_limit: 25,
        });

        expect(pages).toBe(3);
        expect(tasks.map((task) => task.title)).toEqual(expected);
        await expect(
          pageOf(one, { p_view: "all", p_search: "todo 61" }),
        ).resolves.toEqual({ tasks: [], next: null });
      }));

    it("accepts up to 500 characters in a task search, even when the caller skips the app", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const limit = "é".repeat(500);

        await addTasks(one, [
          {
            title: "Review",
            donor: await partnerOf(one, "Sécret", { anonymous: true }),
          },
        ]);

        await expect(
          pageAttempt(one, { p_search: limit }),
        ).resolves.toMatchObject({
          ok: true,
        });
        await expect(
          pageAttempt(one, { p_search: `${limit}a` }),
        ).resolves.toMatchObject({
          ok: false,
          code: "22023",
          message: "task_search_invalid",
        });
      }));

    it("never finds a hidden partner by an accented stored name, and finds them by the label shown with or without accents (FR-76)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const other = await missionaryIn(A);

        await addTasks(one, [
          {
            title: "anonymous",
            donor: await partnerOf(one, "Sécretname One", { anonymous: true }),
          },
          {
            title: "unstated",
            donor: await partnerOf(one, "Sécretname Two", { anonymous: null }),
          },
          {
            title: "restricted",
            donor: await partnerOf(one, "Sécretname Three", {
              restricted: true,
            }),
          },
          {
            title: "theirs",
            donor: await partnerOf(other, "Sécretname Four"),
          },
          { title: "named", donor: await partnerOf(one, "Ópennames Pártner") },
        ]);

        const nowhere = "no such text anywhere";

        for (const p_view of ["all", "board"]) {
          const unknown = await pageText(one, { p_view, p_search: nowhere });

          for (const p_search of [
            "secretname",
            "Sécretname",
            "SE\u0301CRETNAME ONE",
            "secretname three",
          ]) {
            await expect(
              pageText(one, { p_view, p_search }),
              `${p_view}, ${p_search}`,
            ).resolves.toEqual(unknown);
          }
        }

        const titles = async (p_search: string) =>
          (await pageOf(one, { p_view: "all", p_search })).tasks.map(
            (task) => task.title,
          );

        await expect(titles("ánonymous pártner")).resolves.toEqual([
          "anonymous",
          "unstated",
          "restricted",
        ]);
        await expect(titles("opennames")).resolves.toEqual(["named"]);
        await expect(titles("partner")).resolves.toEqual([
          "anonymous",
          "unstated",
          "restricted",
          "named",
        ]);
      }));

    it("never names, finds or counts a hidden partner by the stored name, and finds them by the label shown", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const other = await missionaryIn(A);

        const hidden = {
          anonymous: await partnerOf(one, "Secretname One", {
            anonymous: true,
          }),
          unstated: await partnerOf(one, "Secretname Two", { anonymous: null }),
          restricted: await partnerOf(one, "Secretname Three", {
            restricted: true,
          }),
          theirs: await partnerOf(other, "Secretname Four"),
        };

        const named = await partnerOf(one, "Opennames Partner");

        await addTasks(one, [
          { title: "anonymous", donor: hidden.anonymous },
          { title: "unstated", donor: hidden.unstated },
          { title: "restricted", donor: hidden.restricted },
          { title: "theirs", donor: hidden.theirs },
          { title: "named", donor: named },
        ]);

        const raw = await pageText(one, { p_view: "all" });
        expect(raw).not.toContain("Secretname");
        expect(
          pageSchema
            .parse(JSON.parse(raw))
            .tasks.map((task) => [
              task.title,
              task.donor_id,
              task.donor_named,
              task.donor_name,
              task.donor_email === null,
            ]),
        ).toEqual([
          ["anonymous", hidden.anonymous, false, null, true],
          ["unstated", hidden.unstated, false, null, true],
          ["restricted", hidden.restricted, false, null, true],
          ["theirs", null, false, null, true],
          ["named", named, true, "Opennames Partner", false],
        ]);

        for (const p_search of ["Secretname", "secretname one", "Three", "@"]) {
          const nowhere = "no such text anywhere";
          await expect(
            pageText(one, { p_view: "all", p_search }),
          ).resolves.toEqual(
            await pageText(one, { p_view: "all", p_search: nowhere }),
          );
          await expect(
            pageText(one, { p_view: "board", p_search }),
          ).resolves.toEqual(
            await pageText(one, { p_view: "board", p_search: nowhere }),
          );
        }

        const byLabel = await pageOf(one, {
          p_view: "all",
          p_search: ANONYMOUS_DONOR_LABEL.toUpperCase(),
        });

        expect(byLabel.tasks.map((task) => task.title)).toEqual([
          "anonymous",
          "unstated",
          "restricted",
        ]);
        expect(
          (await pageOf(one, { p_view: "all", p_search: "names" })).tasks.map(
            (task) => task.title,
          ),
        ).toEqual(["named"]);

        serve(one);
        const routed = await getTasks(one, "view=all");
        expect(routed).not.toContain("Secretname");
        expect(routed.split(ANONYMOUS_DONOR_LABEL)).toHaveLength(4);
      }));

    it("answers a partner of another worker, of another organization and of no one alike", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const sameOrganization = await partnerOf(await missionaryIn(A), "Same");
        const elsewhere = await partnerOf(await missionaryIn(B), "Elsewhere");
        await addTasks(one, [{ donor: sameOrganization }, {}]);

        const answersFor = async (donor: string) => ({
          page: await pageOf(one, { p_view: "all", p_donor_id: donor }),
          board: await boardOf(one, { p_donor_id: donor }),
          counts: await countsOf(one, donor),
        });

        const noOne = await answersFor(randomUUID());
        expect(noOne.page).toEqual({ tasks: [], next: null });
        await expect(answersFor(sameOrganization)).resolves.toEqual(noOne);
        await expect(answersFor(elsewhere)).resolves.toEqual(noOne);
      }));

    it("answers only the caller's own tasks and refuses staff, donors and callers with no session", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const two = await missionaryIn(A);
        const other = await missionaryIn(B);
        await addTasks(one, [{ title: "one", due: "2026-01-01T00:00:00Z" }]);
        await addTasks(two, [{ title: "two" }]);
        const [theirs = ""] = await addTasks(other, [{ title: "other" }]);

        for (const [who, title] of [
          [one, "one"],
          [two, "two"],
          [other, "other"],
        ] as const) {
          expect(
            (await pageOf(who, { p_view: "all" })).tasks.map(
              (task) => task.title,
            ),
          ).toEqual([title]);
          expect((await countsOf(who)).by_status.not_started).toBe(1);
        }

        expect((await countsOf(two)).oldest_overdue).toBeNull();

        const giver = await person(db, A, { link: true, donor: true });
        await role(db, null);

        const giverAssignment = readRowId(
          (
            await db.query(
              `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
               VALUES ($1, $2, 'donor', true) RETURNING id`,
              [giver.user, A.tenant],
            )
          ).rows[0],
        );

        const refused = [
          await staff(db, A, "admin"),
          { user: giver.user, tenant: A.tenant, assignment: giverAssignment },
          { ...one, tenant: B.tenant },
          { ...one, assignment: other.assignment },
        ];

        const calls: [string, unknown[]][] = [
          ["SELECT public.missionary_task_page()", []],
          [
            "SELECT public.missionary_task_counts($1, $2)",
            [DAY.start, DAY.end],
          ],
          ["SELECT public.missionary_task_sort_key('waiting')", []],
          [
            "SELECT public.missionary_task_sort_key('waiting', NULL, $1)",
            [theirs],
          ],
        ];

        for (const who of refused) {
          for (const [sql, params] of calls) {
            expect((await asCaller(db, who, sql, params)).code, sql).toBe(
              "42501",
            );
          }
        }

        for (const name of ["anon", "service_role", "tenant_guard"]) {
          for (const signature of [PAGE, COUNTS, SORT_KEY]) {
            const { rows } = await db.query(
              "SELECT has_function_privilege($1, $2, 'EXECUTE') AS allowed",
              [name, signature],
            );

            expect(rows, `${name} ${signature}`).toEqual([
              { allowed: name === "tenant_guard" && signature === SORT_KEY },
            ]);
          }
        }
      }));

    it("refuses an unknown view, a missing or empty day, and a broken cursor", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        await addTasks(one, [{}, {}]);
        const { next } = await pageOf(one, { p_limit: 1 });
        const day = { p_day_start: DAY.start, p_day_end: DAY.end };

        const broken: PageArguments[] = [
          { p_view: "late" },
          { p_view: null },
          { p_view: "overdue" },
          { p_view: "today", p_day_start: DAY.start },
          { p_view: "today", p_day_start: DAY.end, p_day_end: DAY.start },
          { p_view: "overdue", p_day_start: DAY.start, p_day_end: DAY.start },
          { p_view: "board", p_after: next },
          { p_after: {} },
          { p_after: "text" },
          { p_after: null },
          { p_after: [] },
          { p_after: { ...next, id: "1" } },
          { p_after: { ...next, sort: "high" } },
          { p_after: { ...next, created: "2026-13-45" } },
          { p_after: { ...next, done: null } },
        ];

        for (const args of broken) {
          expect(
            (await pageAttempt(one, args)).code,
            JSON.stringify(args),
          ).toBe("22023");
        }

        expect((await pageAttempt(one, { p_view: "today", ...day })).ok).toBe(
          true,
        );

        for (const [start, end] of [
          [null, DAY.end],
          [DAY.start, null],
          [DAY.end, DAY.start],
        ]) {
          expect(
            (
              await asCaller(
                db,
                one,
                "SELECT public.missionary_task_counts($1, $2)",
                [start, end],
              )
            ).code,
          ).toBe("22023");
        }

        expect((await sortKey(one, "pending")).code).toBe("22023");
        expect((await sortKey(one, null)).code).toBe("22023");
      }));

    it("keeps the page size between 1 and 100", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        await addTasks(
          one,
          Array.from({ length: 130 }, () => ({})),
        );

        for (const [asked, given] of [
          [0, 1],
          [-5, 1],
          [undefined, 50],
          [100, 100],
          [101, 100],
          [2_147_483_647, 100],
        ]) {
          expect(
            (await pageOf(one, asked === undefined ? {} : { p_limit: asked }))
              .tasks,
          ).toHaveLength(given ?? 0);
        }
      }));

    it("works out a place from the whole column, also from tasks the browser has not loaded", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);
        const other = await missionaryIn(A);
        const [theirs = ""] = await addTasks(other, [{ sort: 5 }]);

        await expect(keyOf(one, "not_started")).resolves.toBeGreaterThan(
          1_700_000_000,
        );

        const [first = "", second = "", third = "", moved = "", waiting = ""] =
          await addTasks(one, [
            { sort: 100 },
            { sort: 200, status: "pending" },
            { sort: 400 },
            { sort: 300 },
            { sort: 9000, status: "waiting" },
          ]);

        const task = moved;

        await expect(
          keyOf(one, "not_started", {
            task,
            before: first,
            after: second,
          }),
        ).resolves.toBe(150);
        await expect(
          keyOf(one, "not_started", { task, before: first }),
        ).resolves.toBe(150);
        await expect(
          keyOf(one, "not_started", { task, before: second }),
        ).resolves.toBe(300);
        await expect(
          keyOf(one, "not_started", { task, after: third }),
        ).resolves.toBe(300);
        await expect(
          keyOf(one, "not_started", {
            task,
            before: first,
            after: third,
          }),
        ).resolves.toBe(300);
        await expect(
          keyOf(one, "not_started", { task, after: first }),
        ).resolves.toBe(0);
        await expect(
          keyOf(one, "not_started", { task, before: third }),
        ).resolves.toBe(500);
        await expect(keyOf(one, "not_started", { task })).resolves.toBe(500);
        await expect(
          keyOf(one, "not_started", { before: second }),
        ).resolves.toBe(250);
        await expect(
          keyOf(one, "in_progress", { task }),
        ).resolves.toBeGreaterThan(1_700_000_000);
        await expect(keyOf(one, "in_progress")).resolves.toBe(9100);
        await expect(
          keyOf(one, "not_started", {
            task,
            before: waiting,
            after: second,
          }),
        ).resolves.toBe(150);
        await expect(
          keyOf(one, "not_started", {
            task,
            before: second,
            after: theirs,
          }),
        ).resolves.toBe(300);

        const answers = [];

        for (const before of [theirs, randomUUID(), waiting, moved]) {
          const { code, message } = await sortKey(one, "not_started", {
            task,
            before,
          });

          answers.push({ code, message });
        }

        expect(answers).toEqual(
          Array.from({ length: 4 }, () => ({
            code: "P0002",
            message: "task_place_not_found",
          })),
        );
      }));

    it("moves and creates tasks where the route is told, and still takes a key from an open tab", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const one = await missionaryIn(A);

        const [first = "", hidden = "", last = ""] = await addTasks(one, [
          { sort: 100 },
          { sort: 200 },
          { sort: 300 },
        ]);

        serve(one);

        const change = async (
          id: string,
          body: JsonObject,
          expectedVersion = 1,
        ) => {
          const response = await PATCH(
            routeRequest(one, `tasks/${id}`, {
              method: "PATCH",
              body: { ...body, expectedVersion },
            }),
            { params: Promise.resolve({ taskId: id }) },
          );

          const answer: unknown = await response.json();

          return { status: response.status, body: answer };
        };

        await expect(
          change(last, {
            status: "not_started",
            place: { before_id: first, after_id: null },
          }),
        ).resolves.toMatchObject({
          status: 200,
          body: { task: { sort_key: 150 } },
        });
        await expect(
          change(hidden, {
            status: "waiting",
            place: { before_id: null, after_id: null },
          }),
        ).resolves.toMatchObject({
          status: 200,
          body: { task: { status: "waiting" } },
        });
        await expect(change(first, { sort_key: 42 })).resolves.toMatchObject({
          status: 200,
          body: { task: { sort_key: 42 } },
        });
        await expect(
          change(
            last,
            {
              status: "not_started",
              place: { before_id: randomUUID(), after_id: null },
            },
            2,
          ),
        ).resolves.toMatchObject({
          status: 409,
          body: {
            error: "Your task list has changed. Refresh it and try again.",
          },
        });

        const created = await POST(
          routeRequest(one, "tasks", {
            method: "POST",
            body: {
              title: "New",
              place: { before_id: null, after_id: first },
            },
          }),
        );

        await expect(created.json()).resolves.toMatchObject({
          task: { sort_key: -58 },
        });
        expect(created.status).toBe(201);
      }));

    it("is owned and granted as registered, and its read-only check answers true", () =>
      inTx(db, async () => {
        await role(db, null);

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS name, pg_get_userbyid(p.proowner) AS owner,
                  p.provolatile, p.prosecdef, p.proconfig, p.proacl::text AS acl
             FROM pg_proc AS p
            WHERE p.oid = ANY ($1::regprocedure[])
               OR p.pronamespace = 'private'::regnamespace
                  AND p.proname IN ('task_status_of', 'task_type_of', 'task_priority_of', 'task_in_view')
            ORDER BY p.prosecdef DESC, p.proname`,
          [[PAGE, COUNTS, SORT_KEY]],
        );

        const reader = {
          owner: "postgres",
          provolatile: "s",
          prosecdef: true,
          proconfig: ['search_path=""', "plan_cache_mode=force_custom_plan"],
          acl: "{postgres=X/postgres,authenticated=X/postgres}",
        };

        const helper = {
          owner: "postgres",
          provolatile: "i",
          prosecdef: false,
          proconfig: null,
          acl: "{postgres=X/postgres}",
        };

        expect(rows).toHaveLength(7);

        const forCommand = (acl: string) =>
          acl.replace("}", ",tenant_guard=X/postgres}");

        expect(rows.slice(0, 3)).toMatchObject([
          reader,
          reader,
          { ...reader, acl: forCommand(reader.acl) },
        ]);
        expect(rows.slice(3)).toMatchObject([
          helper,
          helper,
          { ...helper, acl: forCommand(helper.acl) },
          helper,
        ]);

        const check = /-- Check begins\n(?<sql>[\s\S]+?)-- Check ends/
          .exec(readFileSync(MIGRATION, "utf-8"))
          ?.groups?.sql?.replaceAll(/^-- /gm, "");

        const answer = await db.query<unknown[]>({
          text: check ?? "",
          rowMode: "array",
        });

        expect(answer.rows).toEqual([[true]]);
      }));
  },
);
