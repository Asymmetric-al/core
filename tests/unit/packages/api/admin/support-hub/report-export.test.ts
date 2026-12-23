import { NextRequest } from "next/server";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { GET } from "../../../../../../packages/api/src/admin/support-hub/report-export";
import {
  serializeSupportReportExport,
  supportReportRecordType,
} from "../../../../../../packages/api/src/admin/support-hub/report-export-projection";
import { buildServerSupportReportSeries } from "../../../../../../packages/api/src/admin/support-hub/report-series";
import { ApiHttpError } from "../../../../../../packages/api/src/shared/http-errors";
import { policies } from "../../projection/fixtures";

import type { Tables } from "@asym/database/types";

type Conversation = Pick<
  Tables<"support_conversations">,
  | "id"
  | "tenant_id"
  | "inbox_id"
  | "status"
  | "assignee_agent_id"
  | "team_id"
  | "first_message_at"
  | "first_responded_at"
  | "last_customer_message_at"
  | "last_message_direction"
  | "snoozed_until"
  | "resolved_at"
  | "created_at"
>;

type Message = Pick<
  Tables<"support_messages">,
  | "id"
  | "tenant_id"
  | "conversation_id"
  | "type"
  | "direction"
  | "delivery_state"
  | "is_private"
  | "posted_at"
>;

type LabelLink = Pick<
  Tables<"support_conversation_labels">,
  "tenant_id" | "conversation_id" | "label_id"
>;

interface ReportTables {
  support_conversations: Conversation[];
  support_messages: Message[];
  support_labels: Pick<Tables<"support_labels">, "id" | "tenant_id" | "name">[];
  support_conversation_labels: LabelLink[];
  support_agents: Pick<Tables<"support_agents">, "id" | "tenant_id" | "name">[];
  support_teams: Pick<Tables<"support_teams">, "id" | "tenant_id" | "name">[];
  support_business_hours: Pick<
    Tables<"support_business_hours">,
    "id" | "tenant_id" | "is_default" | "weekly_schedule" | "holidays"
  >[];
}

type ReportRow = Partial<Conversation & Message & LabelLink>;

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "report-audit-fixture");
});

afterAll(() => vi.unstubAllEnvs());

const transportErrors: unknown[] = [];

function checkedTransport(transport: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await transport(input, init);
    } catch (error) {
      transportErrors.push(error);
      throw error;
    }
  };
}

const tables: ReportTables = {
  support_conversations: [],
  support_messages: [],
  support_labels: [],
  support_conversation_labels: [],
  support_agents: [],
  support_teams: [],
  support_business_hours: [],
};

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

const ASSIGNMENT = {
  tenantId: TENANT_ID,
  userId: USER_ID,
  assignmentId: "33333333-3333-4333-8333-333333333333",
  revision: "1",
  membershipRole: "staff" as const,
  staffRole: "development" as const,
  isTenantAdmin: false,
};

function createPagedSessionClient(source: ReportTables) {
  const rangeCalls: { table: string; from: number; to: number }[] = [];

  const reportTables = new Map<string, ReportRow[]>(Object.entries(source));

  const transport: typeof fetch = async (input, init) => {
    if (
      init?.method !== "GET" ||
      !postgrestRequestUrl(input).pathname.startsWith("/rest/v1/")
    ) {
      throw new Error("Unexpected report read");
    }

    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);
    const rows = reportTables.get(table);

    if (!rows) {
      throw new Error(`Unexpected report table: ${table}`);
    }

    const predicates: ((row: ReportRow) => boolean)[] = [];
    const orders: [string, boolean][] = [];

    for (const [column, filter] of searchParams) {
      if (column === "order") {
        for (const rule of filter.split(",")) {
          const [key, direction] = rule.split(".");
          orders.push([z.string().parse(key), direction !== "desc"]);
        }
      } else if (
        column !== "offset" &&
        column !== "limit" &&
        column !== "select"
      ) {
        const value = filter.slice(filter.indexOf(".") + 1);
        predicates.push((row) => {
          const field = Object.entries(row).find(
            ([key]) => key === column,
          )?.[1];

          if (filter.startsWith("in.(")) {
            return value
              .slice(1, -1)
              .split(",")
              .some((item) => item === field);
          }

          if (filter.startsWith("gte.")) {
            return field !== null && field !== undefined && field >= value;
          }

          if (filter.startsWith("lt.")) {
            return field !== null && field !== undefined && field < value;
          }

          const expected = column === "is_private" ? value === "true" : value;

          if (filter.startsWith("eq.")) {
            return field === expected;
          }

          if (filter.startsWith("neq.")) {
            return field !== expected;
          }

          throw new Error(`Unsupported report filter ${filter}`);
        });
      }
    }

    const out = rows.filter((row) => predicates.every((keep) => keep(row)));
    out.sort((a, b) => {
      for (const [column, asc] of orders) {
        const av = Object.entries(a).find(([key]) => key === column)?.[1] ?? "";
        const bv = Object.entries(b).find(([key]) => key === column)?.[1] ?? "";

        if (av !== bv) {
          return av < bv === asc ? -1 : 1;
        }
      }

      return 0;
    });
    const offset = searchParams.get("offset");
    const limit = searchParams.get("limit");

    if (offset !== null && limit !== null) {
      const from = Number(offset);
      const to = from + Number(limit) - 1;
      rangeCalls.push({ table, from, to });

      return Response.json(out.slice(from, to + 1));
    }

    return Response.json(out);
  };

  return {
    client: createFakeSupabaseClient(checkedTransport(transport)),
    rangeCalls,
    transport,
  };
}

function makeConv(overrides: Partial<Conversation> & { id: string }) {
  return {
    tenant_id: TENANT_ID,
    inbox_id: "inbox-1",
    status: "open",
    assignee_agent_id: null,
    team_id: null,
    first_message_at: "2026-06-01T10:00:00.000Z",
    first_responded_at: null,
    last_customer_message_at: null,
    last_message_direction: "inbound",
    snoozed_until: null,
    resolved_at: null,
    created_at: "2026-06-01T10:00:00.000Z",
    ...overrides,
  };
}

function callExportRoute(queryString: string) {
  const { transport } = createPagedSessionClient(tables);
  vi.stubGlobal(
    "fetch",
    checkedTransport(async (input, init) => {
      const { origin, pathname, searchParams } = postgrestRequestUrl(input);

      if (origin !== "http://127.0.0.1:54321") {
        throw new Error("Unexpected report origin");
      }

      if (
        init?.method === "POST" &&
        pathname === "/rest/v1/rpc/record_export_audit" &&
        new Headers(init.headers).get("authorization") ===
          "Bearer report-audit-fixture"
      ) {
        z.object({
          p_membership_id: z.literal(ASSIGNMENT.assignmentId),
          p_actor_user_id: z.literal(USER_ID),
          p_action: z.literal("support_report_exported"),
          p_resource_type: z.literal("support_report"),
        }).parse(await new Request(input, init).json());

        return Response.json(null);
      }

      if (
        new Headers(init?.headers).get("authorization") !==
        "Bearer report-fixture"
      ) {
        throw new Error("Missing report session");
      }

      if (init?.method === "GET" && pathname === "/auth/v1/user") {
        return Response.json({ id: USER_ID });
      }

      if (
        init?.method === "GET" &&
        pathname === "/rest/v1/profiles" &&
        searchParams.get("user_id") === `eq.${USER_ID}`
      ) {
        return Response.json({ id: USER_ID });
      }

      if (
        init?.method === "POST" &&
        pathname === "/rest/v1/rpc/current_user_assignments"
      ) {
        return Response.json([
          {
            id: ASSIGNMENT.assignmentId,
            user_id: ASSIGNMENT.userId,
            tenant_id: ASSIGNMENT.tenantId,
            role: ASSIGNMENT.membershipRole,
            staff_role: ASSIGNMENT.staffRole,
            is_tenant_admin: ASSIGNMENT.isTenantAdmin,
            updated_at: ASSIGNMENT.revision,
          },
        ]);
      }

      if (
        init?.method === "POST" &&
        pathname === "/rest/v1/rpc/check_staff_session"
      ) {
        return Response.json({
          state: "active",
          user_id: USER_ID,
          session_id: "session",
          proof: "password",
        });
      }

      if (init?.method === "GET" && pathname === "/rest/v1/field_policies") {
        if (
          searchParams.get("record_type") !== `eq.${supportReportRecordType}` ||
          searchParams.get("surface") !== "eq.mission_control" ||
          searchParams.get("tenant_id") !== "is.null"
        ) {
          throw new Error("Wrong support policy scope");
        }

        return Response.json(
          ["key", "label", "value", "secondary"].map((fieldKey) => ({
            record_type: supportReportRecordType,
            field_key: fieldKey,
            surface: "mission_control",
            tenant_id: null,
            visible: true,
            editable: false,
            exportable: true,
            sensitivity_category: fieldKey === "label" ? "contact" : "public",
          })),
        );
      }

      return await transport(input, init);
    }),
  );

  const request = new NextRequest(
    `http://localhost/api/admin/support/reports/export?${queryString}`,
    {
      headers: {
        "sec-fetch-site": "same-origin",
        authorization: "Bearer report-fixture",
        "x-asym-role-class": "staff",
      },
    },
  );

  return GET(request);
}

describe("Support Hub server report export series parity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tables.support_conversations = [];
    tables.support_messages = [];
    tables.support_labels = [];
    tables.support_conversation_labels = [];
    tables.support_agents = [];
    tables.support_teams = [];
    tables.support_business_hours = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();

    if (transportErrors.length > 0) {
      throw new AggregateError(
        transportErrors.splice(0),
        "Unexpected report transport",
      );
    }
  });

  it("paginates beyond 1,000 rows without truncation", async () => {
    tables.support_conversations = Array.from({ length: 1250 }, (_, index) =>
      makeConv({
        id: `conv-${String(index).padStart(4, "0")}`,
        created_at: "2026-06-01T12:00:00.000Z",
      }),
    );
    const { client, rangeCalls } = createPagedSessionClient(tables);

    const series = await buildServerSupportReportSeries(client, TENANT_ID, {
      slice: "volume",
      format: "json",
      from: "2026-06-01T00:00:00.000Z",
      to: "2026-06-02T00:00:00.000Z",
      groupBy: "day",
      scopeKind: "all",
      scopeId: null,
      businessHoursOnly: false,
      tz: "UTC",
      columns: null,
    });

    expect(series.total).toBe(1250);
    expect(series.buckets).toHaveLength(1);
    expect(series.buckets[0]?.value).toBe(1250);
    expect(rangeCalls).toEqual([
      { table: "support_conversations", from: 0, to: 999 },
      { table: "support_conversations", from: 1000, to: 1999 },
    ]);
  });

  it("throws an explicit ApiHttpError instead of returning partial totals when the safety cap is exceeded", async () => {
    tables.support_conversations = Array.from({ length: 6 }, (_, index) =>
      makeConv({
        id: `conv-${index}`,
        created_at: "2026-06-01T12:00:00.000Z",
      }),
    );
    const { client } = createPagedSessionClient(tables);
    await expect(
      buildServerSupportReportSeries(
        client,
        TENANT_ID,
        {
          slice: "volume",
          format: "csv",
          from: "2026-06-01T00:00:00.000Z",
          to: "2026-06-02T00:00:00.000Z",
          groupBy: "day",
          scopeKind: "all",
          scopeId: null,
          businessHoursOnly: false,
          tz: "UTC",
          columns: null,
        },
        { pageSize: 3, maxRows: 5 },
      ),
    ).rejects.toBeInstanceOf(ApiHttpError);
  });

  it("excludes unconfirmed outbound email before applying the sent export row limit", async () => {
    tables.support_conversations = [makeConv({ id: "conv-sent" })];
    tables.support_messages = [
      "draft",
      "queued",
      "stored",
      "sending",
      "failed",
      "bounced",
      "sent",
      "delivered",
    ].map((state, index) => ({
      id: state,
      tenant_id: TENANT_ID,
      conversation_id: "conv-sent",
      type: "email",
      direction: "outbound",
      delivery_state: state,
      is_private: false,
      posted_at: `2026-06-0${index + 1}T10:30:00.000Z`,
    }));

    const series = await buildServerSupportReportSeries(
      createPagedSessionClient(tables).client,
      TENANT_ID,
      {
        slice: "messages-sent",
        format: "json",
        from: "2026-06-01T00:00:00.000Z",
        to: "2026-06-09T00:00:00.000Z",
        groupBy: "day",
        scopeKind: "all",
        scopeId: null,
        businessHoursOnly: false,
        columns: null,
      },
      { pageSize: 2, maxRows: 2 },
    );

    expect(series.total).toBe(2);
    expect(series.buckets).toMatchObject([
      { key: "2026-06-07", value: 1 },
      { key: "2026-06-08", value: 1 },
    ]);
  });

  it("filters messages using the tenant default business-hours schedule when businessHoursOnly=true", async () => {
    tables.support_conversations = [makeConv({ id: "conv-bh" })];
    tables.support_business_hours = [
      {
        id: "bh-1",
        tenant_id: TENANT_ID,
        is_default: true,
        weekly_schedule: [
          {
            day: "monday",
            enabled: true,
            openTime: "09:00",
            closeTime: "17:00",
          },
        ],
        holidays: [],
      },
    ];
    tables.support_messages = [
      {
        id: "msg-in-hours",
        delivery_state: "sent",
        tenant_id: TENANT_ID,
        conversation_id: "conv-bh",
        type: "email",
        direction: "outbound",
        is_private: false,
        posted_at: "2026-06-01T10:30:00.000Z",
      },
      {
        id: "msg-after-hours",
        delivery_state: "delivered",
        tenant_id: TENANT_ID,
        conversation_id: "conv-bh",
        type: "email",
        direction: "outbound",
        is_private: false,
        posted_at: "2026-06-01T20:30:00.000Z",
      },
    ];

    const res = await callExportRoute(
      "slice=messages-sent&format=json&from=2026-06-01T00:00:00.000Z&to=2026-06-02T00:00:00.000Z&businessHoursOnly=true",
    );

    expect(res.status).toBe(200);

    const body: unknown = await res.json();
    expect(body).toHaveProperty("total", 1);
    expect(body).toHaveProperty("buckets", [
      { key: "2026-06-01", label: "2026-06-01", value: 1, secondary: null },
    ]);
  });

  it("excludes already-answered open conversations from customer-waiting and includes unanswered open/pending", async () => {
    tables.support_conversations = [
      makeConv({
        id: "conv-waiting-open",
        status: "open",
        last_message_direction: "inbound",
        last_customer_message_at: "2026-06-01T11:50:00.000Z",
      }),
      makeConv({
        id: "conv-waiting-pending",
        status: "pending",
        last_message_direction: "inbound",
        last_customer_message_at: "2026-06-01T11:40:00.000Z",
      }),
      makeConv({
        id: "conv-answered-open",
        status: "open",
        last_message_direction: "outbound",
        last_customer_message_at: "2026-06-01T08:00:00.000Z",
      }),
      makeConv({
        id: "conv-resolved",
        status: "resolved",
        last_message_direction: "inbound",
        last_customer_message_at: "2026-06-01T07:00:00.000Z",
      }),
    ];
    const { client } = createPagedSessionClient(tables);

    const series = await buildServerSupportReportSeries(
      client,
      TENANT_ID,
      {
        slice: "customer-waiting",
        format: "json",
        from: "2026-06-01T00:00:00.000Z",
        to: "2026-06-02T00:00:00.000Z",
        groupBy: "day",
        scopeKind: "all",
        scopeId: null,
        businessHoursOnly: false,
        tz: "UTC",
        columns: null,
      },
      { now: new Date("2026-06-01T12:00:00.000Z") },
    );

    expect(series.total).toBe(15);
    expect(series.buckets).toHaveLength(1);
    expect(series.buckets[0]).toMatchObject({
      key: "2026-06-01",
      value: 15,
      secondary: 2,
    });
  });

  it("buckets day boundaries in the requested IANA timezone and rejects invalid tz with 400", async () => {
    tables.support_conversations = [
      makeConv({
        id: "conv-late-utc",
        created_at: "2026-06-02T01:30:00.000Z",
      }),
    ];

    const nyRes = await callExportRoute(
      "slice=volume&format=json&from=2026-06-01T00:00:00.000Z&to=2026-06-03T00:00:00.000Z&tz=America/New_York",
    );

    expect(nyRes.status).toBe(200);

    await expect(nyRes.json()).resolves.toHaveProperty(
      "buckets.0.key",
      "2026-06-01",
    );

    const utcRes = await callExportRoute(
      "slice=volume&format=json&from=2026-06-01T00:00:00.000Z&to=2026-06-03T00:00:00.000Z&tz=UTC",
    );

    expect(utcRes.status).toBe(200);

    await expect(utcRes.json()).resolves.toHaveProperty(
      "buckets.0.key",
      "2026-06-02",
    );

    const invalidTz = await callExportRoute(
      "slice=volume&format=json&tz=Mars/Olympus_Mons",
    );

    expect(invalidTz.status).toBe(400);
  });

  it("computes duration totals as the overall sample average rather than summing daily averages", async () => {
    tables.support_conversations = [
      makeConv({
        id: "conv-day1",
        created_at: "2026-06-01T10:00:00.000Z",
        first_message_at: "2026-06-01T10:00:00.000Z",
        first_responded_at: "2026-06-01T10:10:00.000Z",
        resolved_at: "2026-06-01T10:10:00.000Z",
      }),
      makeConv({
        id: "conv-day2",
        created_at: "2026-06-02T10:00:00.000Z",
        first_message_at: "2026-06-02T10:00:00.000Z",
        first_responded_at: "2026-06-02T10:20:00.000Z",
        resolved_at: "2026-06-02T10:20:00.000Z",
      }),
    ];
    const { client } = createPagedSessionClient(tables);

    for (const slice of ["first-response", "resolution"] as const) {
      const series = await buildServerSupportReportSeries(client, TENANT_ID, {
        slice,
        format: "json",
        from: "2026-06-01T00:00:00.000Z",
        to: "2026-06-03T00:00:00.000Z",
        groupBy: "day",
        scopeKind: "all",
        scopeId: null,
        businessHoursOnly: false,
        tz: "UTC",
        columns: null,
      });

      expect(series.buckets.map((b) => b.value)).toEqual([10, 20]);
      expect(series.total).toBe(15);
    }
  });

  it("emits separate Open and Pending buckets with combined total for open-count", async () => {
    tables.support_conversations = [
      makeConv({ id: "c-open-1", status: "open" }),
      makeConv({ id: "c-open-2", status: "open" }),
      makeConv({ id: "c-pending-1", status: "pending" }),
      makeConv({ id: "c-resolved-1", status: "resolved" }),
    ];
    const { client } = createPagedSessionClient(tables);

    const series = await buildServerSupportReportSeries(client, TENANT_ID, {
      slice: "open-count",
      format: "json",
      from: "2026-06-01T00:00:00.000Z",
      to: "2026-06-02T00:00:00.000Z",
      groupBy: "day",
      scopeKind: "all",
      scopeId: null,
      businessHoursOnly: false,
      tz: "UTC",
      columns: null,
    });

    expect(series.total).toBe(3);
    expect(
      series.buckets.map(({ key, label, value }) => ({ key, label, value })),
    ).toEqual([
      { key: "open", label: "Open", value: 2 },
      { key: "pending", label: "Pending", value: 1 },
    ]);
  });

  it("splits snoozed-count into Currently snoozed and Ready to wake", async () => {
    tables.support_conversations = [
      makeConv({
        id: "c-snoozed-future",
        status: "snoozed",
        snoozed_until: "2026-06-01T15:00:00.000Z",
      }),
      makeConv({
        id: "c-snoozed-indefinite",
        status: "snoozed",
        snoozed_until: null,
      }),
      makeConv({
        id: "c-snoozed-ready",
        status: "snoozed",
        snoozed_until: "2026-06-01T11:00:00.000Z",
      }),
    ];
    const { client } = createPagedSessionClient(tables);

    const series = await buildServerSupportReportSeries(
      client,
      TENANT_ID,
      {
        slice: "snoozed-count",
        format: "json",
        from: "2026-06-01T00:00:00.000Z",
        to: "2026-06-02T00:00:00.000Z",
        groupBy: "day",
        scopeKind: "all",
        scopeId: null,
        businessHoursOnly: false,
        tz: "UTC",
        columns: null,
      },
      { now: new Date("2026-06-01T12:00:00.000Z") },
    );

    expect(series.total).toBe(3);
    expect(
      series.buckets.map(({ key, label, value }) => ({ key, label, value })),
    ).toEqual([
      { key: "snoozed", label: "Currently snoozed", value: 2 },
      { key: "ready-to-wake", label: "Ready to wake", value: 1 },
    ]);
  });

  it("sets label-mix total to in-range conversation count instead of summing label counts", async () => {
    tables.support_conversations = [
      makeConv({ id: "c-1", created_at: "2026-06-01T10:00:00.000Z" }),
      makeConv({ id: "c-2", created_at: "2026-06-01T11:00:00.000Z" }),
    ];
    tables.support_labels = [
      { id: "l-1", tenant_id: TENANT_ID, name: "Receipts" },
      { id: "l-2", tenant_id: TENANT_ID, name: "Urgent" },
    ];
    tables.support_conversation_labels = [
      { tenant_id: TENANT_ID, conversation_id: "c-1", label_id: "l-1" },
      { tenant_id: TENANT_ID, conversation_id: "c-1", label_id: "l-2" },
      { tenant_id: TENANT_ID, conversation_id: "c-2", label_id: "l-1" },
    ];
    const { client } = createPagedSessionClient(tables);

    const series = await buildServerSupportReportSeries(client, TENANT_ID, {
      slice: "label-mix",
      format: "json",
      from: "2026-06-01T00:00:00.000Z",
      to: "2026-06-02T00:00:00.000Z",
      groupBy: "day",
      scopeKind: "all",
      scopeId: null,
      businessHoursOnly: false,
      tz: "UTC",
      columns: null,
    });

    expect(series.total).toBe(2);
    expect(series.buckets.map((b) => b.value)).toEqual([2, 1]);
  });

  it("omits total from the JSON envelope when value is denied by field_policies while preserving buckets and CSV", () => {
    const deniedValuePolicies = policies(
      "mission_control",
      supportReportRecordType,
      [
        {
          fieldKey: "key",
          visible: true,
          exportable: true,
          sensitivityCategory: "public",
        },
        {
          fieldKey: "label",
          visible: true,
          exportable: true,
          sensitivityCategory: "contact",
        },
        {
          fieldKey: "value",
          visible: false,
          exportable: false,
          sensitivityCategory: "internal",
        },
        {
          fieldKey: "secondary",
          visible: true,
          exportable: true,
          sensitivityCategory: "public",
        },
      ],
    );

    const report = {
      slice: "volume" as const,
      generatedAt: "2026-06-01T12:00:00.000Z",
      unit: "count" as const,
      total: 42,
      buckets: [
        {
          key: "2026-06-01",
          label: "2026-06-01",
          value: 42,
          secondary: null,
          revision: "rev-1",
        },
      ],
    };

    const jsonOut = serializeSupportReportExport(
      report,
      ASSIGNMENT,
      deniedValuePolicies,
      "json",
      null,
    );

    const parsed: unknown = JSON.parse(jsonOut.body);
    expect(parsed).not.toHaveProperty("total");
    expect(parsed).toHaveProperty("columns", ["key", "label", "secondary"]);
    expect(parsed).toHaveProperty("buckets", [
      { key: "2026-06-01", label: "2026-06-01", secondary: null },
    ]);

    const csvOut = serializeSupportReportExport(
      report,
      ASSIGNMENT,
      deniedValuePolicies,
      "csv",
      null,
    );

    const lines = csvOut.body.replace(/^\uFEFF/, "").split("\r\n");
    expect(lines[0]).toBe('"key","label","secondary"');
    expect(lines[1]).toBe('"2026-06-01","2026-06-01",""');
  });
});
