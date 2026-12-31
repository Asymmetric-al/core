import { randomUUID } from "node:crypto";
import { crmTaskPageSchema } from "@asym/database/types";
import type { CrmTaskRow, CrmTaskSort } from "@asym/database/types";
import { NextRequest } from "next/server";
import type pg from "pg";
import { afterAll, assert, beforeAll, expect, test, vi } from "vitest";
import { GET as listTasks } from "../../../apps/admin/app/api/admin/crm/tasks/route";
import {
  createTenantFixture,
  membershipIdForRole,
  removeTenantFixture,
} from "./fixtures";
import type { TenantFixture } from "./fixtures";
import { adminDatabase, claimsOfUser, describeLive } from "./live-stack";
import { mintToken } from "./tokens";

describeLive("AL-612 CRM tasks route through PostgREST", (stack) => {
  let db: pg.Client;
  let tenant: TenantFixture;
  let otherTenant: TenantFixture;
  let token: string;
  let assignment: string;
  let cleanupFixture: (() => Promise<void>) | undefined;
  let seededIds: string[] = [];
  let mineIds: string[] = [];
  let literalSummary = "";
  let asciiPrefixFirstId = "";
  let asciiPrefixSecondId = "";

  const asciiLongA = `${"A".repeat(200)}${"X".repeat(1300)}`;
  const asciiLongB = `${"A".repeat(200)}${"Y".repeat(1300)}`;
  const thaiLong = "ก".repeat(500);
  const emojiLong = "🙂".repeat(400);

  beforeAll(async () => {
    db = await adminDatabase(stack);
    tenant = await createTenantFixture(db, "CrmTasksLive");
    otherTenant = await createTenantFixture(db, "CrmTasksOther");

    const ownerProfile = await db.query<{ id: string }>(
      "select id from public.profiles where user_id = $1 limit 1",
      [tenant.userId],
    );

    const otherProfile = await db.query<{ id: string }>(
      "select id from public.profiles where user_id = $1 limit 1",
      [otherTenant.userId],
    );

    const ownerProfileId = ownerProfile.rows[0]?.id;
    const otherProfileId = otherProfile.rows[0]?.id;
    assert.isDefined(ownerProfileId);
    assert.isDefined(otherProfileId);

    const createdTaskIds: string[] = [];
    const createdItemIds: string[] = [];

    cleanupFixture = async () => {
      if (createdItemIds.length) {
        await db.query(
          "delete from public.mission_control_attention_items where id = any($1::uuid[])",
          [createdItemIds],
        );
      }

      if (createdTaskIds.length) {
        await db.query(
          "delete from public.mission_control_tasks where id = any($1::uuid[])",
          [createdTaskIds],
        );
      }

      assert.deepEqual(await removeTenantFixture(db, otherTenant), []);
      assert.deepEqual(await removeTenantFixture(db, tenant), []);
    };

    assignment = await membershipIdForRole(
      db,
      tenant.userId,
      tenant.tenantId,
      "staff",
    );
    token = mintToken(await claimsOfUser(db, tenant.userId), stack.jwtSecret);
    literalSummary = `Check 100% receipt (batch, #42) ${randomUUID().slice(0, 8)}`;

    const seedRow = async (spec: {
      tenantId: string;
      summary: string;
      issueType: string;
      urgency: "critical" | "high" | "normal";
      status: "open" | "in_progress";
      assigneeProfileId: string | null;
      dueAt: string | null;
      firstSeenAt: string;
      lastSeenAt: string;
    }) => {
      const taskId = randomUUID();
      const itemId = randomUUID();
      createdTaskIds.push(taskId);
      createdItemIds.push(itemId);

      await db.query(
        `insert into public.mission_control_tasks
           (id, tenant_id, title, description, source_module, issue_type, status, urgency, assignee_profile_id, due_at, created_by_kind)
         values ($1, $2, 'Internal task title', 'Internal secret evt_live', 'contribution_operations', $3, $4, $5, $6, $7::timestamptz, 'system')`,
        [
          taskId,
          spec.tenantId,
          spec.issueType,
          spec.status,
          spec.urgency,
          spec.assigneeProfileId,
          spec.dueAt,
        ],
      );

      await db.query(
        `insert into public.mission_control_attention_items
           (id, tenant_id, task_id, dedupe_key, issue_type, urgency, status, summary, first_seen_at, last_seen_at)
         values ($1, $2, $3, $4, $5, $6, 'open', $7, $8::timestamptz, $9::timestamptz)`,
        [
          itemId,
          spec.tenantId,
          taskId,
          `crm-tasks-live:${taskId}`,
          spec.issueType,
          spec.urgency,
          spec.summary,
          spec.firstSeenAt,
          spec.lastSeenAt,
        ],
      );

      return taskId;
    };

    const rows = [
      await seedRow({
        tenantId: tenant.tenantId,
        summary: asciiLongA,
        issueType: "receipt_failed",
        urgency: "critical",
        status: "in_progress",
        assigneeProfileId: ownerProfileId,
        dueAt: "2026-12-30T10:00:00.123456Z",
        firstSeenAt: "2026-12-20T10:00:00Z",
        lastSeenAt: "2026-12-29T10:00:00Z",
      }),
      await seedRow({
        tenantId: tenant.tenantId,
        summary: asciiLongB,
        issueType: "receipt_failed",
        urgency: "critical",
        status: "open",
        assigneeProfileId: null,
        dueAt: "2026-12-30T10:00:00.123456Z",
        firstSeenAt: "2026-12-21T10:00:00Z",
        lastSeenAt: "2026-12-28T10:00:00Z",
      }),
      await seedRow({
        tenantId: tenant.tenantId,
        summary: thaiLong,
        issueType: "receipt_failed",
        urgency: "high",
        status: "in_progress",
        assigneeProfileId: ownerProfileId,
        dueAt: null,
        firstSeenAt: "2026-12-22T10:00:00Z",
        lastSeenAt: "2026-12-27T10:00:00Z",
      }),
      await seedRow({
        tenantId: tenant.tenantId,
        summary: emojiLong,
        issueType: "receipt_failed",
        urgency: "normal",
        status: "open",
        assigneeProfileId: null,
        dueAt: null,
        firstSeenAt: "2026-12-23T10:00:00Z",
        lastSeenAt: "2026-12-26T10:00:00Z",
      }),
      await seedRow({
        tenantId: tenant.tenantId,
        summary: literalSummary,
        issueType: "receipt_failed",
        urgency: "high",
        status: "open",
        assigneeProfileId: ownerProfileId,
        dueAt: "2026-12-31T15:00:00Z",
        firstSeenAt: "2026-12-24T10:00:00Z",
        lastSeenAt: "2026-12-25T10:00:00Z",
      }),
    ];

    await seedRow({
      tenantId: tenant.tenantId,
      summary: "Finance-gated dispute hidden from general staff",
      issueType: "payment_dispute",
      urgency: "critical",
      status: "open",
      assigneeProfileId: ownerProfileId,
      dueAt: "2026-12-29T11:00:00Z",
      firstSeenAt: "2026-12-24T10:00:00Z",
      lastSeenAt: "2026-12-29T11:00:00Z",
    });

    const [aId, bId, thaiId, , literalId] = rows;
    assert.isDefined(aId);
    assert.isDefined(bId);
    assert.isDefined(thaiId);
    assert.isDefined(literalId);

    const [firstSorted, secondSorted] = [aId, bId].toSorted();
    assert.isDefined(firstSorted);
    assert.isDefined(secondSorted);
    asciiPrefixFirstId = firstSorted;
    asciiPrefixSecondId = secondSorted;
    seededIds = rows;
    mineIds = [aId, thaiId, literalId];

    await seedRow({
      tenantId: otherTenant.tenantId,
      summary: "Foreign organization task should never appear",
      issueType: "receipt_failed",
      urgency: "critical",
      status: "open",
      assigneeProfileId: otherProfileId,
      dueAt: "2026-12-29T12:00:00Z",
      firstSeenAt: "2026-12-24T10:00:00Z",
      lastSeenAt: "2026-12-29T12:00:00Z",
    });

    const send = fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const url = new URL(req.url);

        if (url.pathname === "/auth/v1/user") {
          return Response.json({ id: tenant.userId });
        }

        assert.isTrue(url.pathname.startsWith("/rest/v1/"), url.pathname);

        return await send(
          url.href.replace(`${url.origin}/rest/v1`, stack.postgrestUrl),
          req,
        );
      },
    );
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await cleanupFixture?.();
    await db?.end();
  });

  async function readPage(query: URLSearchParams) {
    const response = await listTasks(
      new NextRequest(`http://localhost:3030/api/admin/crm/tasks?${query}`, {
        headers: {
          authorization: `Bearer ${token}`,
          "x-asym-tenant": tenant.tenantId,
          "x-asym-assignment": assignment,
          "x-asym-role-class": "staff",
        },
      }),
    );

    expect(response.status, await response.clone().text()).toBe(200);

    return crmTaskPageSchema.parse(await response.json());
  }

  async function walkAll(baseParams: Record<string, string>) {
    const rows: CrmTaskRow[] = [];
    const cursorLengths: number[] = [];
    let after: string | null = null;
    let guard = 0;

    do {
      guard += 1;
      expect(guard).toBeLessThanOrEqual(20);

      const query = new URLSearchParams(baseParams);
      query.set("limit", "1");

      if (after) {
        query.set("after", after);
      }

      const page = await readPage(query);

      if (page.nextCursor) {
        cursorLengths.push(page.nextCursor.length);
      }

      rows.push(...page.rows);
      after = page.nextCursor;
    } while (after !== null);

    return { rows, cursorLengths };
  }

  test.each<{ field: CrmTaskSort["field"]; dir: CrmTaskSort["dir"] }>([
    { field: "urgency", dir: "asc" },
    { field: "urgency", dir: "desc" },
    { field: "dueAt", dir: "asc" },
    { field: "dueAt", dir: "desc" },
    { field: "lastSeenAt", dir: "asc" },
    { field: "lastSeenAt", dir: "desc" },
    { field: "firstSeenAt", dir: "asc" },
    { field: "firstSeenAt", dir: "desc" },
    { field: "summary", dir: "asc" },
    { field: "summary", dir: "desc" },
  ])(
    "walks every page for $field $dir without skipping, duplicating, or exceeding cursor limits",
    async ({ field, dir }) => {
      const { rows: walked, cursorLengths } = await walkAll({
        scope: "all",
        sort: field,
        dir,
      });

      expect(cursorLengths.every((length) => length <= 2048)).toBe(true);
      expect(walked.map((row) => row.id).toSorted()).toEqual(
        seededIds.toSorted(),
      );
      expect(new Set(walked.map((row) => row.id)).size).toBe(seededIds.length);
      expect(
        walked.every((row) => row.partyId === null && row.partyName === null),
      ).toBe(true);
    },
  );

  test.each(["asc", "desc"] as const)(
    "keeps null dueAt rows last in %s order across page boundaries",
    async (dir) => {
      const { rows: walked } = await walkAll({
        scope: "all",
        sort: "dueAt",
        dir,
      });

      const firstNull = walked.findIndex((row) => row.dueAt === null);
      expect(firstNull).toBe(3);
      expect(walked.slice(firstNull).every((row) => row.dueAt === null)).toBe(
        true,
      );
    },
  );

  test.each(["asc", "desc"] as const)(
    "preserves full 1500-ASCII, 500-Thai, and 400-emoji summaries and breaks 200-char prefix ties in %s order",
    async (dir) => {
      const { rows: walked, cursorLengths } = await walkAll({
        scope: "all",
        sort: "summary",
        dir,
      });

      expect(cursorLengths.length).toBeGreaterThanOrEqual(4);
      expect(cursorLengths.every((length) => length <= 2048)).toBe(true);

      const byId = new Map(walked.map((row) => [row.id, row.summary]));
      expect(byId.get(seededIds[0] ?? "")).toBe(asciiLongA);
      expect(byId.get(seededIds[1] ?? "")).toBe(asciiLongB);
      expect(byId.get(seededIds[2] ?? "")).toBe(thaiLong);
      expect(byId.get(seededIds[3] ?? "")).toBe(emojiLong);

      const firstPos = walked.findIndex((row) => row.id === asciiPrefixFirstId);

      const secondPos = walked.findIndex(
        (row) => row.id === asciiPrefixSecondId,
      );

      expect(dir === "asc" ? firstPos < secondPos : firstPos > secondPos).toBe(
        true,
      );
    },
  );

  test("pins My tasks above user OR filters and searches literal , % ( ) cleanly through PostgREST", async () => {
    const { rows: mineWalk } = await walkAll({
      scope: "mine",
      sort: "urgency",
      dir: "asc",
      filter: JSON.stringify({
        or: [
          { field: "urgency", op: "in", value: ["critical"] },
          { field: "status", op: "in", value: ["open"] },
        ],
      }),
    });

    expect(mineWalk.every((row) => row.assignedToMe)).toBe(true);
    expect(mineWalk.map((row) => row.id).toSorted()).toEqual(
      [mineIds[0] ?? "", mineIds[2] ?? ""].toSorted(),
    );

    const literalPage = await readPage(
      new URLSearchParams({
        scope: "mine",
        q: literalSummary,
        sort: "summary",
        dir: "asc",
      }),
    );

    expect(literalPage.rows).toHaveLength(1);
    expect(literalPage.rows[0]?.summary).toBe(literalSummary);
  });
});
