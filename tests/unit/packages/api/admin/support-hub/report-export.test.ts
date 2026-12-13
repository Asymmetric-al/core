import { createAuditLogger } from "@asym/lib/audit/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../../../../../packages/api/src/admin/support-hub/report-export";
import {
  serializeSupportReportExport,
  supportReportRecordType,
} from "../../../../../../packages/api/src/admin/support-hub/report-export-projection";
import { buildServerSupportReportSeries } from "../../../../../../packages/api/src/admin/support-hub/report-series";
import { ApiHttpError } from "../../../../../../packages/api/src/shared/http-errors";
import { policies } from "../../projection/fixtures";

const { auditInsert, loadPoliciesMock, tables } = vi.hoisted(() => ({
  auditInsert: vi.fn(),
  loadPoliciesMock: vi.fn(),
  tables: {
    support_conversations: [] as Record<string, unknown>[],
    support_messages: [] as Record<string, unknown>[],
    support_labels: [] as Record<string, unknown>[],
    support_conversation_labels: [] as Record<string, unknown>[],
    support_agents: [] as Record<string, unknown>[],
    support_teams: [] as Record<string, unknown>[],
    support_business_hours: [] as Record<string, unknown>[],
  },
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));

vi.mock("@asym/database/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: auditInsert }),
}));

vi.mock("../../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
}));

vi.mock("../../../../../../packages/api/src/field-policies/reader", () => ({
  loadFieldPolicies: loadPoliciesMock,
}));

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

function createPagedSessionClient(
  source: Record<string, Record<string, unknown>[]>,
) {
  const rangeCalls: Array<{ table: string; from: number; to: number }> = [];

  const makeQuery = (table: string, rows: Record<string, unknown>[]) => {
    const predicates: Array<(row: Record<string, unknown>) => boolean> = [];
    const orders: Array<[string, boolean]> = [];
    let slice: [number, number] | null = null;

    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        predicates.push((row) => row[col] === val);

        return chain;
      },
      neq: (col: string, val: unknown) => {
        predicates.push((row) => row[col] !== val);

        return chain;
      },
      in: (col: string, vals: unknown[]) => {
        predicates.push((row) => vals.includes(row[col]));

        return chain;
      },
      gte: (col: string, val: unknown) => {
        predicates.push(
          (row) => row[col] != null && String(row[col]) >= String(val),
        );

        return chain;
      },
      lt: (col: string, val: unknown) => {
        predicates.push(
          (row) => row[col] != null && String(row[col]) < String(val),
        );

        return chain;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orders.push([col, opts?.ascending ?? true]);

        return chain;
      },
      range: (from: number, to: number) => {
        rangeCalls.push({ table, from, to });
        slice = [from, to];

        return chain;
      },
      then(
        resolve: (value: {
          data: Record<string, unknown>[];
          error: null;
        }) => void,
      ) {
        let out = rows.filter((row) => predicates.every((fn) => fn(row)));

        if (orders.length > 0) {
          out = [...out].sort((a, b) => {
            for (const [col, asc] of orders) {
              const av = String(a[col] ?? "");
              const bv = String(b[col] ?? "");

              if (av !== bv) {
                return asc ? (av < bv ? -1 : 1) : av > bv ? -1 : 1;
              }
            }

            return 0;
          });
        }

        if (slice) {
          out = out.slice(slice[0], slice[1] + 1);
        }

        resolve({ data: out, error: null });
      },
    };

    return chain;
  };

  return {
    rangeCalls,
    client: {
      from: vi.fn((table: string) => makeQuery(table, source[table] ?? [])),
    },
  };
}

function makeConv(
  overrides: Partial<Record<string, unknown>> & { id: string },
): Record<string, unknown> {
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
  const { client } = createPagedSessionClient(tables);

  const auth = {
    isAuthenticated: true,
    tenantId: TENANT_ID,
    userId: USER_ID,
    assignment: ASSIGNMENT,
  };

  const request = new Request(
    `http://localhost/api/admin/support/reports/export?${queryString}`,
    { headers: { "sec-fetch-site": "same-origin" } },
  );

  return GET({
    auth,
    request,
    audit: createAuditLogger(auth as never),
    requestId: "req-export-parity",
    sessionClient: client,
  } as never);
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
    auditInsert.mockResolvedValue({ error: null });
    loadPoliciesMock.mockResolvedValue(
      policies("mission_control", supportReportRecordType, [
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
          visible: true,
          exportable: true,
          sensitivityCategory: "public",
        },
        {
          fieldKey: "secondary",
          visible: true,
          exportable: true,
          sensitivityCategory: "public",
        },
      ]),
    );
  });

  it("paginates beyond 1,000 rows without truncation", async () => {
    tables.support_conversations = Array.from({ length: 1250 }, (_, index) =>
      makeConv({
        id: `conv-${String(index).padStart(4, "0")}`,
        created_at: "2026-06-01T12:00:00.000Z",
      }),
    );
    const { client, rangeCalls } = createPagedSessionClient(tables);

    const series = await buildServerSupportReportSeries(
      client as never,
      TENANT_ID,
      {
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
      },
    );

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
        client as never,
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
        tenant_id: TENANT_ID,
        conversation_id: "conv-bh",
        type: "email",
        direction: "outbound",
        is_private: false,
        posted_at: "2026-06-01T10:30:00.000Z",
      },
      {
        id: "msg-after-hours",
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

    const body = (await res.json()) as {
      total: number;
      buckets: Array<{ key: string; value: number }>;
    };

    expect(body.total).toBe(1);
    expect(body.buckets).toEqual([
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
      client as never,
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

    const nyBody = (await nyRes.json()) as {
      buckets: Array<{ key: string; value: number }>;
    };

    expect(nyBody.buckets[0]?.key).toBe("2026-06-01");

    const utcRes = await callExportRoute(
      "slice=volume&format=json&from=2026-06-01T00:00:00.000Z&to=2026-06-03T00:00:00.000Z&tz=UTC",
    );

    expect(utcRes.status).toBe(200);

    const utcBody = (await utcRes.json()) as {
      buckets: Array<{ key: string; value: number }>;
    };

    expect(utcBody.buckets[0]?.key).toBe("2026-06-02");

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
      const series = await buildServerSupportReportSeries(
        client as never,
        TENANT_ID,
        {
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
        },
      );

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

    const series = await buildServerSupportReportSeries(
      client as never,
      TENANT_ID,
      {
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
      },
    );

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
      client as never,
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

    const series = await buildServerSupportReportSeries(
      client as never,
      TENANT_ID,
      {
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
      },
    );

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

    const parsed = JSON.parse(jsonOut.body) as Record<string, unknown>;
    expect("total" in parsed).toBe(false);
    expect(parsed.columns).toEqual(["key", "label", "secondary"]);
    expect(parsed.buckets).toEqual([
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
