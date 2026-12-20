import type { JsonObject } from "@asym/database/types";
import { z } from "zod";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { getCurrentScope } from "@sentry/nextjs";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../../../packages/api/src/admin/support-hub/report-export";
import type { FieldPolicyRow } from "../../../../packages/api/src/field-policies/reader";

const { auditRpc, policy, data } = vi.hoisted(() => ({
  auditRpc: vi.fn(),
  policy: vi.fn<() => Promise<ReturnType<typeof policies>>>(),
  data: {
    conversations: new Array<JsonObject>(),
    messages: new Array<JsonObject>(),
    labels: new Array<JsonObject>(),
    businessHours: new Array<JsonObject>(),
  },
}));

const auditKey = vi.hoisted(() => {
  const key = "support-export-audit-fixture";
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", key);

  return key;
});

const failures: unknown[] = [];
const captureError = vi.spyOn(getCurrentScope(), "captureException");

afterAll(() => {
  captureError.mockRestore();
  vi.unstubAllEnvs();
});

function policies(
  surface: string,
  recordType: string,
  rows: (Partial<FieldPolicyRow> & Pick<FieldPolicyRow, "fieldKey">)[],
) {
  return rows.map((row) => ({
    record_type: recordType,
    surface,
    field_key: row.fieldKey,
    tenant_id: null,
    visible: row.visible ?? true,
    editable: row.editable ?? false,
    exportable: row.exportable ?? true,
    sensitivity_category: row.sensitivityCategory ?? "public",
  }));
}

const scalar = z.union([z.string(), z.boolean(), z.number()]);

const tables = new Map([
  ["support_conversations", () => data.conversations],
  ["support_messages", () => data.messages],
  ["support_labels", () => data.labels],
  ["support_business_hours", () => data.businessHours],
  ["support_agents", () => []],
  ["support_teams", () => []],
  ["support_conversation_labels", () => []],
]);

function reportRows(rows: JsonObject[], params: URLSearchParams) {
  let filtered = [...rows];
  const offset = Number(params.get("offset") ?? 0);
  const limit = Number(params.get("limit") ?? rows.length);

  for (const [col, predicate] of params) {
    if (["select", "order", "limit", "offset"].includes(col)) {
      continue;
    }

    const dot = predicate.indexOf(".");
    const op = predicate.slice(0, dot);
    const value = predicate.slice(dot + 1);

    if (!["eq", "neq", "in", "gte", "lt"].includes(op)) {
      throw new Error(`Unsupported report predicate ${predicate}`);
    }

    filtered = filtered.filter((row) => {
      const field = row[col];

      if (op === "gte" || op === "lt") {
        if (field === null || field === undefined) {
          return false;
        }

        const actual = scalar.parse(field);

        return op === "gte" ? String(actual) >= value : String(actual) < value;
      }

      if (!(col in row)) {
        return true;
      }

      if (op === "in") {
        return value.slice(1, -1).split(",").includes(z.string().parse(field));
      }

      const expected =
        col === "is_private" ? z.stringbool().parse(value) : value;

      return op === "eq" ? field === expected : field !== expected;
    });
  }

  const orders = params.get("order")?.split(",") ?? [];
  filtered.sort((a, b) => {
    for (const order of orders) {
      const [col, direction] = order.split(".");

      if (!col || (direction !== "asc" && direction !== "desc")) {
        throw new Error(`Unexpected report order ${order}`);
      }

      const av = String(scalar.parse(a[col] ?? ""));
      const bv = String(scalar.parse(b[col] ?? ""));

      if (av !== bv) {
        const ascending = av < bv ? -1 : 1;

        return direction === "asc" ? ascending : -ascending;
      }
    }

    return 0;
  });

  return filtered.slice(offset, offset + limit);
}

afterEach(() => {
  vi.unstubAllGlobals();

  if (failures.length > 0) {
    throw new AggregateError(failures.splice(0), "Unexpected export requests");
  }
});

function loadManifestSupportReportPolicies() {
  const manifest = z
    .object({
      derived_record_types: z.object({
        support_hub_report_buckets: z.record(
          z.string(),
          z.object({
            category: z.enum([
              "public",
              "contact",
              "internal",
              "financial",
              "care",
              "security",
            ]),
            mission_control: z.string(),
          }),
        ),
      }),
    })
    .parse(
      JSON.parse(
        readFileSync(
          path.resolve("docs/security/field-policies/manifest.json"),
          "utf-8",
        ),
      ),
    );

  const entries = manifest.derived_record_types.support_hub_report_buckets;

  return policies(
    "mission_control",
    "support_hub_report_buckets",
    Object.entries(entries).map(([fieldKey, spec]) => ({
      fieldKey,
      visible: spec.mission_control.startsWith("v"),
      editable: spec.mission_control[1] === "e",
      exportable: spec.mission_control[2] === "x",
      sensitivityCategory: spec.category,
    })),
  );
}

async function run(queryString: string, headers?: Record<string, string>) {
  const auth = {
    isAuthenticated: true,
    tenantId: "11111111-1111-4111-8111-111111111111",
    userId: "22222222-2222-4222-8222-222222222222",
    assignment: {
      tenantId: "11111111-1111-4111-8111-111111111111",
      userId: "22222222-2222-4222-8222-222222222222",
      assignmentId: "33333333-3333-4333-8333-333333333333",
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: false,
    },
  };

  const assignment = auth.assignment;
  const authorization = "Bearer support-export";

  const request = new NextRequest(
    `http://localhost/api/admin/support/reports/export?${queryString}`,
    {
      headers: {
        authorization,
        "x-asym-role-class": "staff",
        "x-asym-tenant": auth.tenantId,
        "x-asym-assignment": assignment.assignmentId,
        ...(headers ?? { "sec-fetch-site": "same-origin" }),
      },
    },
  );

  const transport: typeof fetch = async (input, init) => {
    try {
      const req = new Request(input, init);
      const { origin, pathname, searchParams } = new URL(req.url);

      if (
        origin === process.env.NEXT_PUBLIC_SUPABASE_URL &&
        req.method === "POST" &&
        pathname === "/rest/v1/rpc/record_export_audit" &&
        req.headers.get("apikey") === auditKey &&
        req.headers.get("authorization") === `Bearer ${auditKey}`
      ) {
        const { error } = z
          .object({ error: z.object({ message: z.string() }).nullable() })
          .parse(await auditRpc("record_export_audit", await req.json()));

        return error
          ? Response.json(error, { status: 400 })
          : Response.json(null);
      }

      if (
        origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
        req.headers.get("authorization") !== authorization
      ) {
        throw new Error("Unexpected export origin or caller");
      }

      if (req.method === "GET" && pathname === "/auth/v1/user") {
        return Response.json({ id: auth.userId, email: "staff@example.test" });
      }

      if (
        req.method === "GET" &&
        pathname === "/rest/v1/profiles" &&
        searchParams.get("user_id") === `eq.${auth.userId}`
      ) {
        return Response.json({ id: auth.userId });
      }

      if (
        req.method === "POST" &&
        pathname === "/rest/v1/rpc/current_user_assignments"
      ) {
        return Response.json([
          {
            id: assignment.assignmentId,
            user_id: assignment.userId,
            tenant_id: assignment.tenantId,
            role: assignment.membershipRole,
            staff_role: assignment.staffRole,
            is_tenant_admin: assignment.isTenantAdmin,
            updated_at: assignment.revision,
          },
        ]);
      }

      if (
        req.headers.get("x-asym-tenant") !== auth.tenantId ||
        req.headers.get("x-asym-assignment") !== assignment.assignmentId
      ) {
        throw new Error("Unexpected export scope");
      }

      if (
        req.method === "POST" &&
        pathname === "/rest/v1/rpc/check_staff_session"
      ) {
        return Response.json({
          state: "active",
          user_id: auth.userId,
          session_id: "req-support-export-1",
          proof: "password",
        });
      }

      if (
        req.method === "GET" &&
        pathname === "/rest/v1/field_policies" &&
        searchParams.get("record_type") === "eq.support_hub_report_buckets" &&
        searchParams.get("surface") === "eq.mission_control" &&
        searchParams.get("tenant_id") === "is.null"
      ) {
        try {
          return Response.json(await policy());
        } catch (error) {
          if (error instanceof Error && error.message === "policy db offline") {
            return Response.json({ message: error.message }, { status: 400 });
          }

          throw error;
        }
      }

      const rows = tables.get(pathname.slice("/rest/v1/".length));

      if (
        req.method === "GET" &&
        pathname.startsWith("/rest/v1/") &&
        rows &&
        searchParams.get("tenant_id") === `eq.${auth.tenantId}`
      ) {
        return Response.json(reportRows(rows(), searchParams));
      }

      throw new Error(`Unexpected export request: ${req.method} ${req.url}`);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };

  vi.stubGlobal("fetch", transport);
  expect(
    readFileSync(
      "packages/api/src/admin/support-hub/report-export.ts",
      "utf-8",
    ),
  ).not.toMatch(/supabase\/admin|(?:create|get)AdminClient/);
  const result = await GET(request);

  expect(failures).toEqual([]);

  return result;
}

describe("AL-2677 WP4b PR 2: governed Support Hub report export", () => {
  it("deletes the browser report-export builder", () => {
    expect(
      existsSync(
        path.resolve("apps/admin/features/support-hub/lib/report-export.ts"),
      ),
    ).toBe(false);
  });

  it.each([
    {},
    {
      "sec-fetch-site": "cross-site",
      referer: "http://localhost/support/reports",
    },
    { referer: "https://evil.example/support/reports" },
  ] as Record<string, string>[])(
    "refuses cross-origin download request %j before policy load or audit",
    async (headers) => {
      vi.clearAllMocks();
      const response = await run("slice=volume&format=csv", headers);
      expect(response.status).toBe(403);
      expect(policy).not.toHaveBeenCalled();
      expect(auditRpc).not.toHaveBeenCalled();
    },
  );

  it("enforces field-policy projection, omits forbidden and unclassified columns, excludes private notes, audits session actor, and sets hardening headers (D-18: AL-2677 WP4b Wave 3: export audit goes through record_export_audit)", async () => {
    vi.clearAllMocks();
    data.conversations = [
      {
        id: "conv-1",
        tenant_id: "11111111-1111-4111-8111-111111111111",
        inbox_id: "inbox-1",
        subject: "Receipt help",
        status: "open",
        priority: "normal",
        channel: "email",
        assignee_agent_id: null,
        team_id: null,
        external_contact_email: "donor@example.org",
        external_contact_name: "Donor",
        contact_ref: null,
        unread_count: 1,
        message_count: 2,
        first_message_at: "2026-06-01T10:00:00.000Z",
        last_message_at: "2026-06-01T11:00:00.000Z",
        last_customer_message_at: "2026-06-01T10:00:00.000Z",
        last_message_direction: "inbound",
        first_responded_at: null,
        first_response_due_at: null,
        next_response_due_at: null,
        resolved_at: null,
        snoozed_until: null,
        escalated_at: null,
        board_order: 0,
        sla_policy_id: null,
        created_at: "2026-06-01T10:00:00.000Z",
        updated_at: "2026-06-01T11:00:00.000Z",
      },
    ];
    data.messages = [
      {
        id: "msg-email-1",
        tenant_id: "11111111-1111-4111-8111-111111111111",
        conversation_id: "conv-1",
        type: "email",
        direction: "outbound",
        is_private: false,
        delivery_state: "queued",
        author: {
          id: "a1",
          role: "agent",
          name: "Agent",
          email: null,
          avatarUrl: null,
        },
        body: { json: null, html: "<p>Reply</p>", text: "Reply" },
        email_headers: null,
        outbound_send_log_id: null,
        inbound_email_id: null,
        posted_at: "2026-06-01T10:30:00.000Z",
        created_at: "2026-06-01T10:30:00.000Z",
        updated_at: "2026-06-01T10:30:00.000Z",
      },
      {
        id: "msg-note-secret",
        tenant_id: "11111111-1111-4111-8111-111111111111",
        conversation_id: "conv-1",
        type: "note",
        direction: "outbound",
        is_private: true,
        delivery_state: "delivered",
        author: {
          id: "a1",
          role: "agent",
          name: "Agent",
          email: null,
          avatarUrl: null,
        },
        body: {
          json: null,
          html: "<p>CONFIDENTIAL_PRIVATE_NOTE</p>",
          text: "CONFIDENTIAL_PRIVATE_NOTE",
        },
        email_headers: null,
        outbound_send_log_id: null,
        inbound_email_id: null,
        posted_at: "2026-06-01T10:45:00.000Z",
        created_at: "2026-06-01T10:45:00.000Z",
        updated_at: "2026-06-01T10:45:00.000Z",
      },
    ];
    data.messages.push({
      ...data.messages[0],
      id: "msg-sent",
      delivery_state: "sent",
    });
    policy.mockResolvedValue(
      policies("mission_control", "support_hub_report_buckets", [
        { fieldKey: "id", visible: false, exportable: false },
        { fieldKey: "tenant_id", visible: false, exportable: false },
        { fieldKey: "key", visible: true, exportable: true },
        { fieldKey: "label", visible: true, exportable: true },
        { fieldKey: "value", visible: true, exportable: true },
        { fieldKey: "secondary", visible: true, exportable: true },
      ]),
    );
    auditRpc.mockResolvedValue({ error: null });

    const response = await run(
      "slice=messages-sent&format=csv&from=2026-06-01T00:00:00.000Z&to=2026-06-02T00:00:00.000Z&columns=id,tenant_id,unclassified_secret,key,label,value&actorId=forged",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain(
      "sandbox",
    );

    const csv = await response.text();
    const csvLines = csv.replace(/^\uFEFF/, "").split("\r\n");
    const headerLine = csvLines[0] ?? "";
    const firstRow = csvLines[1] ?? "";
    expect(headerLine).toContain("key");
    expect(headerLine).toContain("label");
    expect(headerLine).toContain("value");
    expect(headerLine).not.toMatch(/\bid\b/);
    expect(headerLine).not.toContain("tenant_id");
    expect(headerLine).not.toContain("unclassified_secret");
    expect(csvLines).toHaveLength(2);
    expect(firstRow).toBe('"2026-06-01","2026-06-01","1"');
    expect(csv).not.toContain("CONFIDENTIAL_PRIVATE_NOTE");
    expect(csv).not.toContain("11111111-1111-4111-8111-111111111111");

    expect(auditRpc).toHaveBeenCalledOnce();
    expect(auditRpc.mock.calls[0]?.[0]).toBe("record_export_audit");
    expect(auditRpc.mock.calls[0]?.[1]).toMatchObject({
      p_membership_id: "33333333-3333-4333-8333-333333333333",
      p_actor_user_id: "22222222-2222-4222-8222-222222222222",
    });
    expect(JSON.stringify(auditRpc.mock.calls[0])).not.toContain("forged");
    expect(JSON.stringify(auditRpc.mock.calls[0])).not.toContain(
      "CONFIDENTIAL_PRIVATE_NOTE",
    );
  });

  it("returns 500 with no file when policy load fails, policy set is empty (revoked caller), or audit fails", async () => {
    vi.clearAllMocks();
    policy.mockRejectedValueOnce(new Error("policy db offline"));
    const policyFail = await run("slice=volume&format=csv");
    expect(policyFail.status).toBe(500);
    expect(policyFail.headers.get("content-type")).not.toContain("csv");
    expect(auditRpc).not.toHaveBeenCalled();

    policy.mockResolvedValueOnce(
      policies("mission_control", "support_hub_report_buckets", []),
    );
    const revokedEmpty = await run("slice=volume&format=json");
    expect(revokedEmpty.status).toBe(500);
    expect(revokedEmpty.headers.get("content-disposition")).toBeNull();
    expect(auditRpc).not.toHaveBeenCalled();

    policy.mockResolvedValueOnce(
      policies("mission_control", "support_hub_report_buckets", [
        { fieldKey: "key", visible: true, exportable: true },
        { fieldKey: "label", visible: true, exportable: true },
        { fieldKey: "value", visible: true, exportable: true },
      ]),
    );
    auditRpc.mockResolvedValueOnce({
      error: { message: "audit table unavailable" },
    });
    const auditFail = await run("slice=volume&format=csv");
    expect(auditFail.status).toBe(500);
    expect(auditFail.headers.get("content-type")).not.toContain("csv");
    expect(auditFail.headers.get("content-disposition")).toBeNull();
    await expect(auditFail.text()).resolves.not.toContain(
      "audit table unavailable",
    );
    const extra: unknown = expect.objectContaining({ status: 500 });
    const tags: unknown = expect.any(Object);

    expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
      captureContext: { extra, tags },
    });
  });

  it("exports key, label, value, and secondary under the actual manifest.json categories for both CSV and JSON", async () => {
    vi.clearAllMocks();
    data.conversations = [
      {
        id: "conv-manifest-1",
        tenant_id: "11111111-1111-4111-8111-111111111111",
        inbox_id: "inbox-1",
        status: "open",
        assignee_agent_id: null,
        team_id: null,
        first_message_at: "2026-06-01T10:00:00.000Z",
        first_responded_at: "2026-06-01T10:15:00.000Z",
        last_customer_message_at: "2026-06-01T10:00:00.000Z",
        last_message_direction: "outbound",
        snoozed_until: null,
        resolved_at: null,
        created_at: "2026-06-01T10:00:00.000Z",
      },
    ];
    data.messages = [];
    policy.mockImplementation(async () => loadManifestSupportReportPolicies());
    auditRpc.mockResolvedValue({ error: null });

    const csvRes = await run(
      "slice=first-response&format=csv&from=2026-06-01T00:00:00.000Z&to=2026-06-02T00:00:00.000Z",
    );

    expect(csvRes.status).toBe(200);
    const csvLines = (await csvRes.text()).replace(/^\uFEFF/, "").split("\r\n");
    expect(csvLines[0]).toBe('"key","label","value","secondary"');
    expect(csvLines[1]).toBe('"2026-06-01","2026-06-01","15","1"');

    const jsonRes = await run(
      "slice=first-response&format=json&from=2026-06-01T00:00:00.000Z&to=2026-06-02T00:00:00.000Z",
    );

    expect(jsonRes.status).toBe(200);

    const parsed = z
      .object({
        total: z.number(),
        columns: z.array(z.string()),
        buckets: z.array(z.looseObject({})),
      })
      .parse(await jsonRes.json());

    expect(parsed.columns).toEqual(["key", "label", "value", "secondary"]);
    expect(parsed.total).toBe(15);
    expect(parsed.buckets).toEqual([
      {
        key: "2026-06-01",
        label: "2026-06-01",
        value: 15,
        secondary: 1,
      },
    ]);
  });
});
