/**
 * #2708: the real missionary-portal reads (packages/api/src/missionary-portal)
 * with a real supabase-js service client against two tenants. The reads use
 * the service role, so tenant scoping is the code's own filters; these tests
 * assert on the rows that come back.
 */
import { afterAll, assert, beforeAll, expect, test } from "vitest";

import {
  collectStrings,
  createTenantFixture,
  membershipIdForRole,
  removeTenantFixture,
  SEED_USER_A,
  TENANT_A,
} from "./fixtures";
import type { TenantFixture } from "./fixtures";
import { adminDatabase, describeLive, userClient } from "./live-stack";
import {
  getMissionaryPortalSnapshot,
  listMissionaryTasks,
  resolveMissionaryPortalContext,
} from "../../../packages/api/src/missionary-portal/service";
import {
  readTaskBoard,
  readTaskCounts,
  readTaskPage,
} from "../../../packages/api/src/missionary-portal/task-pages";

import type { RequestSessionClient } from "../../../packages/api/src/shared/request-session-client";
import type pg from "pg";

describeLive("missionary portal reads stay inside their tenant", (stack) => {
  let db: pg.Client;
  let b: TenantFixture;
  let clientA: RequestSessionClient;
  let clientB: RequestSessionClient;
  let wrongTenantClient: RequestSessionClient;
  let aDonorIds: string[];
  let aTaskIds: string[];
  let aAssignmentId: string;
  let bAssignmentId: string;

  beforeAll(async () => {
    db = await adminDatabase(stack);
    b = await createTenantFixture(db);
    aAssignmentId = await membershipIdForRole(
      db,
      SEED_USER_A,
      TENANT_A,
      "missionary",
    );
    bAssignmentId = await membershipIdForRole(
      db,
      b.userId,
      b.tenantId,
      "missionary",
    );
    clientA = await userClient(stack, db, SEED_USER_A, {
      "x-asym-tenant": TENANT_A,
      "x-asym-assignment": aAssignmentId,
    });
    clientB = await userClient(stack, db, b.userId, {
      "x-asym-tenant": b.tenantId,
      "x-asym-assignment": bAssignmentId,
    });
    wrongTenantClient = await userClient(stack, db, b.userId, {
      "x-asym-tenant": TENANT_A,
      "x-asym-assignment": bAssignmentId,
    });
    aDonorIds = (
      await db.query<{ id: string }>(
        "select id::text from public.donors where tenant_id = $1 and ministry_assignment_id = $2",
        [TENANT_A, SEED_USER_A],
      )
    ).rows.map((r) => r.id);
    aTaskIds = (
      await db.query<{ id: string }>(
        "select id::text from public.missionary_tasks where tenant_id = $1 and ministry_assignment_id = $2",
        [TENANT_A, SEED_USER_A],
      )
    ).rows.map((r) => r.id);
  });

  afterAll(async () => {
    if (db !== undefined) {
      const problems = b === undefined ? [] : await removeTenantFixture(db, b);
      await db.end();
      assert.deepEqual(problems, [], "fixture cleanup");
    }
  });

  test("has seeded rows for tenant A to tell apart", () => {
    expect(aDonorIds.length).toBeGreaterThan(0);
    expect(aTaskIds.length).toBeGreaterThan(0);
  });

  test("returns tenant A's snapshot with A's donors and tasks and nothing of B's", async () => {
    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: clientA,
      profileId: SEED_USER_A,
      tenantId: TENANT_A,
      assignmentId: aAssignmentId,
      loginEmail: null,
    });

    const strings = collectStrings(snapshot);
    expect(aDonorIds.some((id) => strings.has(id))).toBe(true);
    expect(aTaskIds.some((id) => strings.has(id))).toBe(true);

    for (const id of [b.donorId, b.taskId, b.missionaryId, b.userId]) {
      expect(strings.has(id), `tenant B id ${id} in A's snapshot`).toBe(false);
    }
  });

  test("returns tenant B's snapshot with B's donor and task and nothing of A's", async () => {
    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: clientB,
      profileId: b.userId,
      tenantId: b.tenantId,
      assignmentId: bAssignmentId,
      loginEmail: null,
    });

    const strings = collectStrings(snapshot);
    expect(strings.has(b.donorId)).toBe(true);
    expect(strings.has(b.taskId)).toBe(true);

    const leaked = [...aDonorIds, ...aTaskIds, TENANT_A, SEED_USER_A].filter(
      (id) => strings.has(id),
    );

    expect(leaked, "tenant A ids in B's snapshot").toEqual([]);
  });

  test("refuses B's missionary under tenant A", async () => {
    await expect(
      resolveMissionaryPortalContext({
        sessionClient: wrongTenantClient,
        profileId: b.userId,
        tenantId: TENANT_A,
        assignmentId: bAssignmentId,
        loginEmail: null,
      }),
    ).rejects.toMatchObject({
      status: 403,
    });
  });

  test("pages through every task of A one at a time, and through none of B's", async () => {
    const read: string[] = [];
    let cursor: string | undefined;

    do {
      const page = await readTaskPage(clientA, {
        view: "all",
        limit: 1,
        cursor,
      });

      read.push(...page.tasks.map(({ id }) => id));
      cursor = page.next ?? undefined;
    } while (cursor !== undefined && read.length <= aTaskIds.length);

    expect(read.toSorted()).toEqual(aTaskIds.toSorted());
  });

  test("answers B's board, totals and places from B's one task", async () => {
    const board = await readTaskBoard(clientB, { view: "board" });

    expect(
      Object.values(board.columns).flatMap(({ tasks }) =>
        tasks.map(({ id }) => id),
      ),
    ).toEqual([b.taskId]);

    const day = {
      dayStart: "2026-12-23T00:00:00Z",
      dayEnd: "2026-12-24T00:00:00Z",
    };

    const { by_status } = await readTaskCounts(clientB, day);
    expect(Object.values(by_status).reduce((sum, n) => sum + n, 0)).toBe(1);

    const place = async (p_before_id: string) =>
      await clientB.rpc("missionary_task_sort_key", {
        p_status: "not_started",
        p_before_id,
      });

    const position: unknown = expect.any(Number);
    await expect(place(b.taskId)).resolves.toMatchObject({ data: position });
    await expect(place(aTaskIds[0] ?? "")).resolves.toMatchObject({
      error: { code: "P0002" },
    });
  });

  test("lists exactly B's task, with B's donor embedded", async () => {
    const tasks = await listMissionaryTasks({
      sessionClient: clientB,
      profileId: b.userId,
      tenantId: b.tenantId,
      assignmentId: bAssignmentId,
    });

    expect(tasks.map((t) => t.id)).toEqual([b.taskId]);
    expect(collectStrings(tasks).has(b.donorId)).toBe(true);
  });
});
