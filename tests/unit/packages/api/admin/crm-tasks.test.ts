import { NextRequest } from "next/server";
import { assert, describe, expect, it } from "vitest";
import {
  crmTaskDefinitionSchema,
  crmTaskFiltersSchema,
  readCrmTaskCursor,
} from "../../../../../packages/database/types/crm-tasks";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  encodeCrmTaskCursor,
  parseCrmTaskQuery,
} from "../../../../../packages/api/src/admin/crm/tasks/query";
import { buildCrmTaskLogic } from "../../../../../packages/api/src/admin/crm/tasks/predicates";
import { listCrmTasks } from "../../../../../packages/api/src/admin/crm/tasks/service";
import { GET } from "../../../../../apps/admin/app/api/admin/crm/tasks/route";
import { administrator } from "./organization-funds-fixture";
import { staffRequests } from "./staff-requests";

const TASK_A = "61200000-0000-4000-8000-000000000001";
const TASK_B = "61200000-0000-4000-8000-000000000002";

const row = {
  tenant_id: administrator.tenantId,
  task_id: TASK_A,
  summary: "Check 100% receipt (batch, #42)",
  summary_sort: "Check 100% receipt (batch, #42)",
  issue_type: "receipt_failed",
  urgency: "critical",
  urgency_rank: 0,
  status: "in_progress",
  due_at: "2026-12-31T15:00:00.000Z",
  assigned_to_me: true,
  is_assigned: true,
  first_seen_at: "2026-12-28T10:00:00.000Z",
  last_seen_at: "2026-12-29T10:00:00.000Z",
  created_at: "2026-12-28T10:00:00.000Z",
  updated_at: "2026-12-29T10:00:00.000Z",
};

const mapped = {
  id: TASK_A,
  summary: "Check 100% receipt (batch, #42)",
  issueType: "receipt_failed",
  issueLabel: "Receipt",
  urgency: "critical",
  status: "in_progress",
  dueAt: "2026-12-31T15:00:00.000Z",
  assignedToMe: true,
  isAssigned: true,
  partyId: null,
  partyName: null,
  firstSeenAt: "2026-12-28T10:00:00.000Z",
  lastSeenAt: "2026-12-29T10:00:00.000Z",
  createdAt: "2026-12-28T10:00:00.000Z",
  updatedAt: "2026-12-29T10:00:00.000Z",
};

const staff = staffRequests("crm-tasks-test", async (url, rpc) => {
  const body: unknown = await rpc.json();

  assert.equal(url.pathname, "/rest/v1/rpc/crm_task_rows");
  assert.deepEqual(body, {
    p_tenant_id: row.tenant_id,
    p_term: null,
  });

  return Response.json([row]);
});

function request(query: string, actor = administrator) {
  staff.select(actor);

  return new NextRequest(
    `https://admin.example.test/api/admin/crm/tasks${query}`,
    { headers: staff.headers() },
  );
}

describe("AL-612 CRM task query and predicate builder", () => {
  it("defaults to My tasks sorted by urgency and rejects unknown, duplicate, or invalid parameters", () => {
    expect(parseCrmTaskQuery(new URLSearchParams())).toEqual({
      scope: "mine",
      sort: { field: "urgency", dir: "asc" },
      search: null,
      filters: { and: [] },
      cursor: null,
      limit: 50,
    });

    expect(() =>
      parseCrmTaskQuery(new URLSearchParams("scope=all&unknown=1")),
    ).toThrow("Invalid task query.");

    expect(() =>
      parseCrmTaskQuery(new URLSearchParams("scope=all&scope=mine")),
    ).toThrow("Invalid task query.");

    expect(() => parseCrmTaskQuery(new URLSearchParams("limit=0"))).toThrow(
      "Invalid task limit.",
    );

    expect(() =>
      parseCrmTaskQuery(new URLSearchParams(`q=${"a".repeat(101)}`)),
    ).toThrow("Task search cannot exceed 100 characters.");
  });

  it("round-trips literal , % ( ) search and cursor values while pinning My tasks above OR filters", () => {
    const literal = "Check 100% receipt (batch, #42)";
    const sort = { field: "summary", dir: "asc" } as const;
    const cursor = encodeCrmTaskCursor("mine", sort, TASK_A, literal);

    expect(readCrmTaskCursor(cursor, "mine", sort)).toEqual({
      id: TASK_A,
      field: "summary",
      direction: "asc",
      scope: "mine",
      value: literal,
    });

    expect(readCrmTaskCursor(cursor, "all", sort)).toBeNull();
    expect(
      readCrmTaskCursor(cursor, "mine", { field: "summary", dir: "desc" }),
    ).toBeNull();

    const params = new URLSearchParams({
      scope: "mine",
      q: literal,
      sort: "summary",
      dir: "asc",
      after: cursor,
      filter: JSON.stringify({
        or: [
          { field: "urgency", op: "in", value: ["critical"] },
          { field: "status", op: "in", value: ["in_progress"] },
        ],
      }),
    });

    const parsed = parseCrmTaskQuery(params);
    expect(parsed.search).toBe(literal);
    expect(parsed.cursor?.value).toBe(literal);

    const logic = buildCrmTaskLogic(
      parsed.scope,
      parsed.filters,
      parsed.cursor,
    );

    expect(logic).toContain("assigned_to_me.eq.true");
    expect(logic).toContain(`summary_sort.gt."${literal}"`);
    expect(logic).toMatch(/^and\(assigned_to_me\.eq\.true,/);
  });

  it("emits unquoted integer continuation values for urgency and nulls-last continuation for dueAt", () => {
    const urgencyCursor = encodeCrmTaskCursor(
      "all",
      { field: "urgency", dir: "asc" },
      TASK_A,
      0,
    );

    const urgencyLogic = buildCrmTaskLogic(
      "all",
      { and: [] },
      readCrmTaskCursor(urgencyCursor, "all", { field: "urgency", dir: "asc" }),
    );

    expect(urgencyLogic).toBe(
      `or(urgency_rank.gt.0,and(urgency_rank.eq.0,task_id.gt."${TASK_A}"))`,
    );

    const dueCursor = encodeCrmTaskCursor(
      "all",
      { field: "dueAt", dir: "asc" },
      TASK_A,
      "2026-12-31T15:00:00.000Z",
    );

    const dueLogic = buildCrmTaskLogic(
      "all",
      { and: [] },
      readCrmTaskCursor(dueCursor, "all", { field: "dueAt", dir: "asc" }),
    );

    expect(dueLogic).toBe(
      `or(due_at.gt."2026-12-31T15:00:00.000Z",and(due_at.eq."2026-12-31T15:00:00.000Z",task_id.gt."${TASK_A}"),due_at.is.null)`,
    );
  });

  it("reserves board viewType in the task definition schema", () => {
    const parsed = crmTaskDefinitionSchema.parse({
      version: 1,
      filters: crmTaskFiltersSchema.parse({ and: [] }),
      sort: [{ field: "urgency", dir: "asc" }],
      columns: ["summary", "urgency", "status", "dueAt", "lastSeenAt"],
      viewType: "board",
    });

    expect(parsed.viewType).toBe("board");
  });
});

describe("AL-612 CRM task list service", () => {
  it("reads one extra row, maps null party placeholders before #618, and continues after the last row", async () => {
    const queries: URLSearchParams[] = [];

    const client = createFakeSupabaseClient(async (input) => {
      queries.push(postgrestRequestUrl(input).searchParams);

      return Response.json([
        row,
        {
          ...row,
          task_id: TASK_B,
          summary: "Second open task",
          urgency: "high",
          urgency_rank: 1,
        },
      ]);
    });

    const params = parseCrmTaskQuery(new URLSearchParams("limit=1&scope=all"));
    const result = await listCrmTasks(client, row.tenant_id, params);

    expect(queries[0]?.get("limit")).toBe("2");
    expect(queries[0]?.get("order")).toBe("urgency_rank.asc,task_id.asc");
    expect(result).toMatchObject({
      limit: 1,
      rows: [mapped],
      hasMore: true,
    });
    expect(
      JSON.parse(Buffer.from(result.nextCursor ?? "", "base64url").toString()),
    ).toEqual({
      id: TASK_A,
      scope: "all",
      field: "urgency",
      direction: "asc",
      value: 0,
    });
  });

  it.each([
    ["dueAt", "due_at.desc.nullslast"],
    ["urgency", "urgency_rank.desc"],
    ["lastSeenAt", "last_seen_at.desc"],
    ["firstSeenAt", "first_seen_at.desc"],
    ["summary", "summary_sort.desc"],
  ])(
    "orders %s with %s and deterministic task_id tie-breaker",
    async (sort, order) => {
      const queries: URLSearchParams[] = [];

      const client = createFakeSupabaseClient(async (input) => {
        queries.push(postgrestRequestUrl(input).searchParams);

        return Response.json([]);
      });

      await listCrmTasks(
        client,
        row.tenant_id,
        parseCrmTaskQuery(new URLSearchParams({ sort, dir: "desc" })),
      );

      expect(queries[0]?.get("order")).toBe(`${order},task_id.desc`);
    },
  );

  it("refuses the entire page even when only the extra row belongs to another tenant", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json([row, { ...row, task_id: TASK_B, tenant_id: "other" }]),
    );

    await expect(
      listCrmTasks(
        client,
        row.tenant_id,
        parseCrmTaskQuery(new URLSearchParams("limit=1&scope=all")),
      ),
    ).rejects.toThrow("Unexpected CRM task scope.");
  });

  it.each([
    ["1500 ASCII", "A".repeat(1500), "A".repeat(200)],
    ["500 Thai", "ก".repeat(500), "ก".repeat(200)],
    ["400 emoji", "🙂".repeat(400), "🙂".repeat(200)],
  ])(
    "preserves full %s summary text while keeping the summary cursor within 2048 chars",
    async (_label, longSummary, summarySort) => {
      const queries: URLSearchParams[] = [];

      const client = createFakeSupabaseClient(async (input) => {
        queries.push(postgrestRequestUrl(input).searchParams);

        return Response.json([
          {
            ...row,
            task_id: TASK_A,
            summary: longSummary,
            summary_sort: summarySort,
          },
          {
            ...row,
            task_id: TASK_B,
            summary: `${longSummary} tail`,
            summary_sort: summarySort,
          },
        ]);
      });

      const firstPage = await listCrmTasks(
        client,
        row.tenant_id,
        parseCrmTaskQuery(
          new URLSearchParams("limit=1&scope=all&sort=summary&dir=asc"),
        ),
      );

      expect(queries[0]?.get("order")).toBe("summary_sort.asc,task_id.asc");
      expect(firstPage.rows[0]?.summary).toBe(longSummary);
      expect(firstPage.hasMore).toBe(true);
      expect(firstPage.nextCursor).toBeTruthy();
      expect((firstPage.nextCursor ?? "").length).toBeLessThanOrEqual(2048);

      const nextQuery = parseCrmTaskQuery(
        new URLSearchParams({
          scope: "all",
          sort: "summary",
          dir: "asc",
          limit: "1",
          after: firstPage.nextCursor ?? "",
        }),
      );

      expect(nextQuery.cursor).toEqual({
        id: TASK_A,
        scope: "all",
        field: "summary",
        direction: "asc",
        value: summarySort,
      });
    },
  );
});

describe("AL-612 GET /api/admin/crm/tasks", () => {
  it("returns the mapped task page for authorized staff", async () => {
    const response = await GET(request("?limit=120&scope=mine"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      rows: [mapped],
      hasMore: false,
      limit: 100,
      nextCursor: null,
    });
  });

  it("refuses callers without admin.crm.manage capability", async () => {
    const donorCaller = {
      ...administrator,
      role: "donor" as const,
      staffRole: null,
      isTenantAdmin: false,
    };

    const response = await GET(request("?scope=mine", donorCaller));

    expect(response.status).toBe(403);
  });

  it("refuses signed-out requests", async () => {
    staff.select(null);

    const response = await GET(
      new NextRequest("https://admin.example.test/api/admin/crm/tasks", {
        headers: staff.headers(),
      }),
    );

    expect(response.status).toBe(401);
  });

  it.each([
    "scope=other",
    "extra=1",
    "limit=2&limit=2",
    "limit=0",
    "limit=-1",
    "limit=abc",
    "sort=title",
    "filter=not-json",
    "after=not-a-valid-cursor",
  ])("rejects invalid query %s with 400", async (query) => {
    expect((await GET(request(`?${query}`))).status).toBe(400);
  });
});
