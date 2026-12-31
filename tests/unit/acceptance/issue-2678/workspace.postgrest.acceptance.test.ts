import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  anon,
  database,
  required,
  service,
  url,
} from "./identity-keys.postgrest-fixture";
import { workspaceFixture } from "./workspace.postgrest-fixture";
import type { Person } from "./workspace.postgrest-fixture";
import * as followers from "../../../../packages/api/src/follower-requests";
import * as follower from "../../../../packages/api/src/follower-requests/request";
import * as metrics from "../../../../packages/api/src/missionaries/metrics";
import * as portal from "../../../../packages/api/src/missionary-portal";
import { POST as addPartner } from "../../../../packages/api/src/missionary-portal/add-partner";
import {
  PATCH as patchDonor,
  POST_ACTIVITY,
} from "../../../../packages/api/src/missionary-portal/donor";
import * as partners from "../../../../packages/api/src/missionary-portal/donors";
import * as task from "../../../../packages/api/src/missionary-portal/task";
import * as tasks from "../../../../packages/api/src/missionary-portal/tasks";
import * as posts from "../../../../packages/api/src/posts";
import * as post from "../../../../packages/api/src/posts/post";
import { POST as withdraw } from "../../../../packages/api/src/posts/withdraw";
import * as profile from "../../../../packages/api/src/profile";

import { readColumn, readText } from "../../../fixtures/pg-results";
import { readResponseRows, readResponse, readResponseText } from "./harness";

vi.hoisted(() => {
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.WP5_IDENTITY_IT_URL ?? "http://127.0.0.1:1",
  );
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.WP5_IDENTITY_IT_SERVICE_KEY ?? "no-key",
  );
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    process.env.WP5_IDENTITY_IT_ANON_KEY ?? "no-key",
  );
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const NOT_SET_UP = "WORKER_RECORD_NOT_SET_UP";

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2678 WP5 rest part C: the missionary workspace by assignment, through the routes, on real tokens and the local stack (two organizations; a second worker whose worker id is the first person's profile id; a caller with no worker record)",
  () => {
    const f = workspaceFixture();
    const { id } = f;
    beforeAll(() => f.provision(), 120_000);

    afterAll(() => f.cleanup(), 120_000);

    const as = (who: Person, tenant: "TA" | "TB" = "TA") => {
      const { assignment } = f.auth(who, tenant);

      if (!assignment) {
        throw new Error("Expected a workspace assignment");
      }

      const send = (method: string, path: string, body?: unknown) => {
        const request = f.request(who, method, path, body);
        request.headers.set("idempotency-key", randomUUID());
        request.headers.set("x-asym-role-class", assignment.membershipRole);
        request.headers.set("x-asym-tenant", assignment.tenantId);
        request.headers.set("x-asym-assignment", assignment.assignmentId);

        return request;
      };

      return { get: (path: string) => send("GET", path), send };
    };

    const route = (key: string) => ({
      params: Promise.resolve({
        taskId: key,
        requestId: key,
        donorId: key,
        postId: key,
        id: key,
      }),
    });

    const json = async (response: Response) => {
      const body = readResponse(await response.clone().json());

      return { status: response.status, body };
    };

    const rowCount = async (sql: string, params: unknown[]) =>
      readText(readColumn((await f.db.query(sql, params)).rows[0], "count"));

    async function workspace(who: Person, tenant: "TA" | "TB") {
      const c = as(who, tenant);

      const snapshot = await json(
        await portal.GET(c.get("/api/missionary/portal")),
      );

      expect(snapshot.status, JSON.stringify(snapshot.body)).toBe(200);

      const roster = await json(
        await partners.GET(c.get("/api/missionary/donors")),
      );

      const picker = await json(
        await partners.GET(c.get("/api/missionary/donors?view=task-picker")),
      );

      expect(picker).toEqual({
        status: 200,
        body: {
          donors: readResponseRows(roster.body.donors).map((row) => ({
            id: row.id,
            name: row.name,
            email: row.email,
            avatar_url: row.avatar_url,
          })),
          hasMore: roster.body.hasMore,
          nextOffset: roster.body.nextOffset,
        },
      });

      const list = await json(await tasks.GET(c.get("/api/missionary/tasks")));

      const requests = await json(
        await followers.GET(c.get("/api/follower-requests?status=pending")),
      );

      const own = await json(await posts.GET(c.get("/api/posts?status=draft")));

      const ids = (rows: unknown) =>
        readResponseRows(rows)
          .map((row) => readResponseText(row, "id"))
          .sort();

      const dashboard = readResponse(snapshot.body.portal);

      return {
        worker: readResponseText(dashboard.publicPage, "missionaryId"),
        partners: ids(dashboard.donorRelationships),
        gifts: ids(dashboard.recentGifts),
        updates: ids(dashboard.ministryUpdates),
        dashboardTasks: ids(dashboard.tasks),
        roster: ids(roster.body.donors),
        tasks: ids(list.body.tasks),
        requests: ids(requests.body.requests),
        own: ids(own.body.posts),
      };
    }

    it("X loads the dashboard figures, partners, tasks, own updates and follower requests of A in A and of B in B, by the worker record of each; the task with no key is not shown (invariant 2, ruling 3, never-1)", async () => {
      const inA = await workspace("X", "TA");
      expect(inA).toEqual({
        worker: id.wXA,
        partners: [id.dXA],
        gifts: [id.gXA],
        updates: [id.pubXA],
        dashboardTasks: [id.tXA],
        roster: [id.dXA, id.dAnon].sort(),
        tasks: [id.tXA],
        requests: [id.frXA, id.frAnon].sort(),
        own: [id.postXA],
      });
      const inB = await workspace("X", "TB");
      expect(inB).toEqual({
        worker: id.wXB,
        partners: [id.dXB],
        gifts: [id.gXB],
        updates: [id.pubXB],
        dashboardTasks: [id.tXB],
        roster: [id.dXB],
        tasks: [id.tXB],
        requests: [id.frXB],
        own: [id.postXB],
      });
    });

    it("Y, whose worker id is X's profile id, sees only Y's rows, and X's rows are none of Y's; in B, where Y has a worker of its own beside X's, each sees only its own book (never-1; fix round C8: B's second worker)", async () => {
      await expect(workspace("Y", "TA")).resolves.toEqual({
        worker: f.wY(),
        partners: [id.dY],
        gifts: [id.gY],
        updates: [id.pubY],
        dashboardTasks: [id.tY],
        roster: [id.dY],
        tasks: [id.tY],
        requests: [id.frY],
        own: [id.postY],
      });
      await expect(workspace("Y", "TB")).resolves.toEqual({
        worker: id.wYB,
        partners: [id.dYB],
        gifts: [id.gYB],
        updates: [id.pubYB],
        dashboardTasks: [id.tYB],
        roster: [id.dYB],
        tasks: [id.tYB],
        requests: [id.frYB],
        own: [id.postYB],
      });
    });

    it("staff read a worker's gift history by the worker's id, also when that id is another person's profile id, and by a profile id only where no worker has that id (C9; red: the id that is Y's worker and X's login answers 500)", async () => {
      const giftsFor = async (asked: string) => {
        const c = as("S", "TA");

        const answer = await json(
          await metrics.GET(
            c.get(`/api/missionaries/${asked}/metrics`),
            route(asked),
          ),
        );

        return answer.status === 200
          ? readResponseRows(answer.body.donations)
              .map((g) => readResponseText(g, "id"))
              .sort()
          : answer.status;
      };

      await expect(giftsFor(readResponseText(f.user, "X"))).resolves.toEqual([
        id.gY,
      ]);
      await expect(giftsFor(id.wXA)).resolves.toEqual([id.gXA]);
      await expect(giftsFor(readResponseText(f.user, "Y"))).resolves.toEqual([
        id.gY,
      ]);
      await expect(giftsFor(id.wXB)).resolves.toBe(404);
    });

    it("the gift history: X asked by X's own profile id gets X's gifts in A, never Y's, whose worker id it equals; Y asked by its worker id gets Y's; another worker's id is not found (ruling 2, never-1, never-2; red: X's analytics answers 500 here)", async () => {
      const giftsOf = async (who: Person, asked: string) => {
        const c = as(who, "TA");

        const answer = await json(
          await metrics.GET(
            c.get(`/api/missionaries/${asked}/metrics`),
            route(asked),
          ),
        );

        return answer.status === 200
          ? readResponseRows(answer.body.donations)
              .map((g) => readResponseText(g, "id"))
              .sort()
          : answer.status;
      };

      await expect(
        giftsOf("X", readResponseText(f.user, "X")),
      ).resolves.toEqual([id.gXA]);
      await expect(giftsOf("X", id.wXA)).resolves.toEqual([id.gXA]);
      await expect(giftsOf("Y", f.wY())).resolves.toEqual([id.gY]);
      await expect(giftsOf("Y", id.wXA)).resolves.toBe(404);
      await expect(giftsOf("X", id.wXB)).resolves.toBe(404);
    });

    it("writes work in each organization and land on the caller's worker key: a task, an activity, a follower decision, a partner's location, the own record (invariant 2, never-3)", async () => {
      for (const tenant of ["TA", "TB"] as const) {
        const c = as("X", tenant);

        const created = await json(
          await tasks.POST(
            c.send("POST", "/api/missionary/tasks", {
              title: `New in ${tenant}`,
            }),
          ),
        );

        expect(created.status, JSON.stringify(created.body)).toBe(201);

        const key = await f.db.query(
          "select missionary_id, ministry_assignment_id as key, tenant_id from public.missionary_tasks where id = $1",
          [readResponse(created.body.task).id],
        );

        expect(key.rows[0]).toEqual({
          missionary_id: f.user.X,
          key: tenant === "TA" ? id.wXA : id.wXB,
          tenant_id: id[tenant],
        });
      }

      const c = as("X", "TA");
      expect(
        (
          await POST_ACTIVITY(
            c.send("POST", "/x", {
              activityType: "call",
              note: "Spoke after church",
            }),
            route(id.dXA),
          )
        ).status,
      ).toBe(201);
      expect(
        (
          await patchDonor(
            c.send("PATCH", "/x", { location: "Prayer" }),
            route(id.dXA),
          )
        ).status,
      ).toBe(200);

      const decided = await json(
        await follower.PATCH(
          c.send("PATCH", "/x", { status: "approved" }),
          route(id.frXA),
        ),
      );

      expect(decided.status).toBe(200);
      expect(decided.body.request).toMatchObject({
        id: id.frXA,
        status: "approved",
        name: "Partner of X in A",
      });
      expect(
        (
          await profile.PATCH(
            c.send("PATCH", "/api/profile", { location: "Serving in A" }),
          )
        ).status,
      ).toBe(200);

      const fields = await f.db.query(
        "select id, location from public.missionaries where id = any($1::uuid[])",
        [[id.wXA, id.wXB, f.wY()]],
      );

      expect(
        Object.fromEntries(
          fields.rows.map((r) => [
            readColumn(r, "id"),
            readColumn(r, "location"),
          ]),
        ),
      ).toEqual({
        [id.wXA]: "Serving in A",
        [id.wXB]: null,
        [f.wY()]: null,
      });
    });

    it("A's routes asked for B's rows, and Y asked for X's, answer not found and write nothing (never-1)", async () => {
      const before = await rowCount(
        "select count(*) from public.donor_activities where tenant_id = any($1::uuid[])",
        [[id.TA, id.TB]],
      );

      for (const [who, target] of [
        ["X", "B"],
        ["Y", "X"],
      ] as const) {
        const c = as(who, "TA");
        const t = target === "B" ? id.tXB : id.tXA;
        const r = target === "B" ? id.frXB : id.frXA;
        const d = target === "B" ? id.dXB : id.dXA;
        expect(
          (
            await task.PATCH(
              c.send("PATCH", "/x", { title: "Taken", expectedVersion: 1 }),
              route(t),
            )
          ).status,
        ).toBe(404);
        expect(
          (
            await task.DELETE(
              c.send("DELETE", "/x", { expectedVersion: 1 }),
              route(t),
            )
          ).status,
        ).toBe(404);
        expect(
          (await follower.DELETE(c.send("DELETE", "/x"), route(r))).status,
        ).toBe(404);
        expect(
          (
            await patchDonor(
              c.send("PATCH", "/x", { location: "Taken" }),
              route(d),
            )
          ).status,
        ).toBe(404);
        expect(
          (
            await POST_ACTIVITY(
              c.send("POST", "/x", { activityType: "note", note: "Taken" }),
              route(d),
            )
          ).status,
        ).toBe(404);
      }

      expect(
        (await post.DELETE(as("Y").send("DELETE", "/x"), route(id.postXA)))
          .status,
      ).toBe(404);
      await expect(
        rowCount(
          "select count(*) from public.donor_activities where tenant_id = any($1::uuid[])",
          [[id.TA, id.TB]],
        ),
      ).resolves.toBe(before);

      const titles = await f.db.query(
        "select id, title from public.missionary_tasks where id = any($1::uuid[])",
        [[id.tXA, id.tXB]],
      );

      expect(
        titles.rows.every((row) => readColumn(row, "title") !== "Taken"),
      ).toBe(true);
    });

    it("an anonymous partner's name and contact reach the worker through none of the new entries: partner list, dashboard, follower requests (never-5)", async () => {
      const c = as("X", "TA");

      const bodies: unknown[] = [
        await (await partners.GET(c.get("/api/missionary/donors"))).json(),
        await (await portal.GET(c.get("/api/missionary/portal"))).json(),
        await (
          await followers.GET(c.get("/api/follower-requests?status=pending"))
        ).json(),
      ];

      for (const body of bodies) {
        const text = JSON.stringify(body);
        expect(text).not.toContain("Hidden Quiet Name");
        expect(text).not.toContain(`quiet-${id.dAnon}`);
      }

      const request = readResponseRows(readResponse(bodies[2]).requests).find(
        (row) => row.id === id.frAnon,
      );

      expect(request).toMatchObject({
        name: "Anonymous partner",
        donor_id: null,
      });
    });

    it("U, a missionary with no worker record here, meets 409 WORKER_RECORD_NOT_SET_UP on all twenty workspace routes, reads and writes alike, and nothing is written (ruling 3, never-4; fix round C8: the ten routes the sweep left out)", async () => {
      const c = as("U", "TA");

      const before = await f.db.query(
        `select (select count(*) from public.donor_activities where tenant_id = $1)::int activities,
                (select count(*) from public.donors where tenant_id = $1)::int partners,
                (select string_agg(coalesce(location, ''), '|' order by id) from public.donors where tenant_id = $1) locations,
                (select string_agg(title, '|' order by id) from public.missionary_tasks where tenant_id = $1) titles,
                (select string_agg(status, '|' order by id) from public.follower_requests where tenant_id = $1) requests,
                (select string_agg(id::text || title || coalesce(review_state, ''), '|' order by id) from public.posts where tenant_id = $1) updates`,
        [id.TA],
      );

      const routes: [string, () => Promise<Response>][] = [
        ["dashboard", () => portal.GET(c.get("/api/missionary/portal"))],
        [
          "gift history",
          () =>
            metrics.GET(
              c.get(`/api/missionaries/${f.user.U}/metrics`),
              route(readResponseText(f.user, "U")),
            ),
        ],
        ["partner list", () => partners.GET(c.get("/api/missionary/donors"))],
        [
          "partner add",
          () =>
            addPartner(
              c.send("POST", "/api/missionary/donors", {
                name: "Into the dark",
                type: "Individual",
                frequency: "Monthly",
                location: "Gulu",
              }),
            ),
        ],
        [
          "partner edit",
          () =>
            patchDonor(
              c.send("PATCH", "/x", { location: "Dark" }),
              route(id.dXA),
            ),
        ],
        [
          "partner activity",
          () =>
            POST_ACTIVITY(
              c.send("POST", "/x", { activityType: "note", note: "Dark" }),
              route(id.dXA),
            ),
        ],
        ["task list", () => tasks.GET(c.get("/api/missionary/tasks"))],
        [
          "task create",
          () =>
            tasks.POST(
              c.send("POST", "/api/missionary/tasks", {
                title: "Into the dark",
              }),
            ),
        ],
        [
          "task edit",
          () =>
            task.PATCH(
              c.send("PATCH", "/x", { title: "Dark", expectedVersion: 1 }),
              route(id.tXA),
            ),
        ],
        [
          "task delete",
          () =>
            task.DELETE(
              c.send("DELETE", "/x", { expectedVersion: 1 }),
              route(id.tXA),
            ),
        ],
        [
          "follower requests",
          () => followers.GET(c.get("/api/follower-requests?status=pending")),
        ],
        [
          "follower decision",
          () =>
            follower.PATCH(
              c.send("PATCH", "/x", { status: "approved" }),
              route(id.frXA),
            ),
        ],
        [
          "follower delete",
          () => follower.DELETE(c.send("DELETE", "/x"), route(id.frXA)),
        ],
        ["own updates", () => posts.GET(c.get("/api/posts?status=draft"))],
        [
          "update create",
          () =>
            posts.POST(
              c.send("POST", "/api/posts", {
                content: "<p>Into the dark</p>",
                visibility: "public",
              }),
            ),
        ],
        [
          "update edit",
          () =>
            post.PATCH(
              c.send("PATCH", "/x", {
                title: "Dark",
                content: "<p>Dark</p>",
                visibility: "public",
                status: "draft",
              }),
              route(id.postXA),
            ),
        ],
        [
          "update withdraw",
          () => withdraw(c.send("POST", "/x"), route(id.postXA)),
        ],
        [
          "update delete",
          () => post.DELETE(c.send("DELETE", "/x"), route(id.postXA)),
        ],
        ["own record", () => profile.GET(c.get("/api/profile"))],
        [
          "own record write",
          () =>
            profile.PATCH(
              c.send("PATCH", "/api/profile", { bio: "Into the dark" }),
            ),
        ],
      ];

      expect(routes).toHaveLength(20);

      for (const [name, invoke] of routes) {
        const answer = await invoke();
        const text = await answer.clone().text();
        expect([name, answer.status], text).toEqual([name, 409]);
        expect([name, readResponse(await answer.json()).code]).toEqual([
          name,
          NOT_SET_UP,
        ]);
      }

      const after = await f.db.query(
        `select (select count(*) from public.donor_activities where tenant_id = $1)::int activities,
                (select count(*) from public.donors where tenant_id = $1)::int partners,
                (select string_agg(coalesce(location, ''), '|' order by id) from public.donors where tenant_id = $1) locations,
                (select string_agg(title, '|' order by id) from public.missionary_tasks where tenant_id = $1) titles,
                (select string_agg(status, '|' order by id) from public.follower_requests where tenant_id = $1) requests,
                (select string_agg(id::text || title || coalesce(review_state, ''), '|' order by id) from public.posts where tenant_id = $1) updates`,
        [id.TA],
      );

      expect(after.rows).toEqual(before.rows);
    });
  },
);
