import { offlineRequests } from "../staff-requests";
import { aroundEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";
import { strictTableClient } from "../../../../../../packages/api/tests/fixtures/strict-table-client";
import { supabaseSupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter";
import { runWithSupportRouteServices } from "../../../../../../packages/api/src/admin/support-hub/route-services";
import { GET } from "../../../../../../apps/admin/app/api/admin/support/counts/route";

import type { getAuthContext } from "@asym/auth/context";

const POSTGREST_MAX_ROWS_FROM_SUPABASE_CONFIG = 1000;
const VISIBLE_BEYOND_EVERY_ROW_CAP = 2500;

const TENANT = "tenant-counted";
const OTHER_TENANT = "tenant-elsewhere";

const STATUS_UPPER_BOUNDS = [
  ["open", 1100],
  ["pending", 1800],
  ["snoozed", 2200],
  ["resolved", VISIBLE_BEYOND_EVERY_ROW_CAP],
] as const;

function statusAt(index: number) {
  return (
    STATUS_UPPER_BOUNDS.find(([, bound]) => index < bound)?.[0] ?? "resolved"
  );
}

type Row = Record<string, string | number | null>;

interface CountedColumns {
  status: string;
  escalated_at: string | null;
  assignee_agent_id: string | null;
}

function conversation(
  tenant: string,
  index: number,
  countedColumns: CountedColumns,
) {
  return {
    tenant_id: tenant,
    id: `${tenant}-conversation-${index}`,
    inbox_id: "inbox",
    subject: `Conversation ${index}`,
    priority: "normal",
    last_message_direction: "inbound",
    unread_count: 0,
    message_count: 1,
    external_contact_email: "contact@example.test",
    updated_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    ...countedColumns,
  } satisfies Row;
}

const counted = Array.from(
  { length: VISIBLE_BEYOND_EVERY_ROW_CAP },
  (_, index) =>
    conversation(TENANT, index, {
      status: statusAt(index),
      escalated_at: index % 7 === 0 ? "2026-01-02T00:00:00.000Z" : null,
      assignee_agent_id: index % 3 === 0 ? null : "agent-counted",
    }),
);

const foreignOpenEscalatedUnassigned = Array.from({ length: 400 }, (_, index) =>
  conversation(OTHER_TENANT, index, {
    status: "open",
    escalated_at: "2026-01-02T00:00:00.000Z",
    assignee_agent_id: null,
  }),
);

const tables = {
  support_conversations: [...counted, ...foreignOpenEscalatedUnassigned],
  support_agents: [
    {
      tenant_id: TENANT,
      id: "agent-counted",
      name: "Agent",
      email: "a@x.test",
    },
    {
      tenant_id: OTHER_TENANT,
      id: "agent-other",
      name: "B",
      email: "b@x.test",
    },
  ],
  support_teams: [],
  support_labels: [],
  support_conversation_labels: [],
} satisfies Record<string, Row[]>;

const tenantFilters: string[] = [];
const requests: string[] = [];

interface CountAnswers {
  failing: string | null;
  withoutTotal: string | null;
}

const answers: CountAnswers = { failing: null, withoutTotal: null };

function bucketOf(searchParams: URLSearchParams) {
  if (searchParams.has("assignee_agent_id")) {
    return "unassigned";
  }

  return (
    searchParams.get("status")?.slice("eq.".length) ??
    (searchParams.has("escalated_at") ? "escalated" : "total")
  );
}

offlineRequests(async (url, request) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    throw new Error(`Unexpected ${request.method} in a count read`);
  }

  const table = url.pathname.slice("/rest/v1/".length);
  requests.push(`${request.method} ${table}`);
  const counting = /count=exact/u.test(request.headers.get("prefer") ?? "");
  const head = request.method === "HEAD";

  if (head && answers.failing === bucketOf(url.searchParams)) {
    return new Response(null, {
      status: 503,
      headers: { "retry-after": "0" },
    });
  }

  const query = strictTableClient<Row>(tables, {
    cap: POSTGREST_MAX_ROWS_FROM_SUPABASE_CONFIG,
  })
    .from(table)
    .select(
      url.searchParams.get("select") ?? "*",
      counting ? { count: "exact", head } : undefined,
    );

  for (const [column, filter] of url.searchParams) {
    if (column === "select") {
      continue;
    } else if (column === "limit") {
      query.limit(Number(filter));
    } else if (column === "order") {
      const [key, direction] = filter.split(".");
      query.order(z.string().parse(key), { ascending: direction === "asc" });
    } else if (filter === "is.null") {
      query.is(column, null);
    } else if (filter === "not.is.null") {
      query.not(column, "is", null);
    } else if (filter.startsWith("neq.")) {
      query.neq(column, filter.slice("neq.".length));
    } else if (filter.startsWith("eq.")) {
      if (column === "tenant_id") {
        tenantFilters.push(`${table}:${filter.slice(3)}`);
      }

      query.eq(column, filter.slice(3));
    } else {
      throw new Error(`Unexpected query ${column}=${filter} on ${table}`);
    }
  }

  const result = await query;

  if (result.error) {
    return Response.json(result.error, { status: 400 });
  }

  const rows = z.array(z.unknown()).nullable().parse(result.data) ?? [];
  const range = rows.length > 0 ? `0-${rows.length - 1}` : "*";

  const total =
    result.count === undefined ||
    (head && answers.withoutTotal === bucketOf(url.searchParams))
      ? "*"
      : String(result.count);

  const headers = { "content-range": `${range}/${total}` };

  return head
    ? new Response(null, { status: 200, headers })
    : Response.json(rows, { headers });
});

const getAuthContextMock = vi.fn<typeof getAuthContext>();

aroundEach(async (run) => {
  await runWithSupportRouteServices(
    { readAuth: getAuthContextMock, adapter: supabaseSupportHubAdapter },
    run,
  );
});

beforeEach(() => {
  tenantFilters.length = 0;
  requests.length = 0;
  answers.failing = null;
  answers.withoutTotal = null;
  getAuthContextMock.mockResolvedValue({
    userId: "auth-user-admin",
    email: "admin@example.test",
    tenantId: TENANT,
    role: "admin",
    assignment: {
      assignmentId: "00000000-0000-4000-8000-000000000001",
      tenantId: TENANT,
      userId: "auth-user-admin",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
      revision: "1",
    },
    memberships: membershipsForRole("admin", TENANT),
    profileId: "profile-admin",
    isAuthenticated: true,
  });
});

function countsRequest() {
  return new Request("https://admin.example.test/api/admin/support/counts", {
    headers: {
      cookie: "__Host-sb-127-auth-token=session",
      authorization: "Bearer fixture",
    },
  });
}

describe("GET /api/admin/support/counts", () => {
  it("counts every visible conversation beyond the list and PostgREST row caps", async () => {
    const response = await GET(countsRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      counts: {
        total: 2500,
        open: 1100,
        pending: 700,
        snoozed: 400,
        resolved: 300,
        escalated: 358,
        unassigned: 734,
      },
    });
  });

  it("counts as unassigned the snoozed work nobody has, and no resolved work", async () => {
    const expected = counted.filter(
      ({ assignee_agent_id, status }) =>
        assignee_agent_id === null && status !== "resolved",
    );

    expect(expected.some(({ status }) => status === "snoozed")).toBe(true);

    const response = await GET(countsRequest());

    await expect(response.json()).resolves.toMatchObject({
      counts: { unassigned: expected.length },
    });
  });

  it("counts in the database without reading conversation rows", async () => {
    await GET(countsRequest());

    expect(requests).not.toHaveLength(0);
    expect(
      requests.every((line) => line === "HEAD support_conversations"),
    ).toBe(true);
  });

  it.each([
    "total",
    "open",
    "pending",
    "snoozed",
    "resolved",
    "escalated",
    "unassigned",
  ])("fails closed when the %s count fails", async (bucket) => {
    answers.failing = bucket;

    const response = await GET(countsRequest());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.not.toHaveProperty("counts");
  });

  it.each(["total", "open", "escalated", "unassigned"])(
    "fails closed when the %s count is missing",
    async (bucket) => {
      answers.withoutTotal = bucket;

      const response = await GET(countsRequest());

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.not.toHaveProperty("counts");
    },
  );

  it("scopes every count to the caller's tenant", async () => {
    await GET(countsRequest());

    expect(tenantFilters.length).toBeGreaterThan(0);
    expect(tenantFilters.every((filter) => filter.endsWith(`:${TENANT}`))).toBe(
      true,
    );
  });

  it("refuses a caller without Support Hub access before reading", async () => {
    getAuthContextMock.mockResolvedValue({
      userId: null,
      email: null,
      tenantId: null,
      role: null,
      assignment: null,
      memberships: [],
      profileId: null,
      isAuthenticated: false,
    });

    const response = await GET(countsRequest());

    expect(response.status).toBe(401);
    expect(tenantFilters).toEqual([]);
  });
});
