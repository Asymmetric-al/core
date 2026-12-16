import type { JsonObject } from "@asym/database/types";
import { z } from "zod";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { createAuditLogger } from "@asym/lib/audit/logger";
import { captureError } from "@asym/lib/monitoring/sentry";
import { describe, expect, it, vi } from "vitest";

import { GET } from "../../../../packages/api/src/admin/support-hub/report-export";
import { policies } from "../../packages/api/projection/fixtures";

const { auditRpc, policy, data } = vi.hoisted(() => ({
  auditRpc: vi.fn(),
  policy: vi.fn(),
  data: {
    conversations: new Array<JsonObject>(),
    messages: new Array<JsonObject>(),
    labels: new Array<JsonObject>(),
    businessHours: new Array<JsonObject>(),
  },
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));

vi.mock("@asym/database/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: auditRpc }),
  getAdminClient: () => {
    throw new Error("getAdminClient must not be called on governed export");
  },
}));

vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
}));

vi.mock("../../../../packages/api/src/field-policies/reader", () => ({
  loadFieldPolicies: policy,
}));

function makeSessionClient() {
  const query = (rows: JsonObject[]) => {
    const predicates: ((row: JsonObject) => boolean)[] = [];
    const orders: [string, boolean][] = [];
    let rangeSlice: [number, number] | null = null;

    const chain = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        predicates.push((row) => (col in row ? row[col] === val : true));

        return chain;
      },
      neq: (col: string, val: unknown) => {
        predicates.push((row) => (col in row ? row[col] !== val : true));

        return chain;
      },
      in: (col: string, vals: unknown[]) => {
        predicates.push((row) => (col in row ? vals.includes(row[col]) : true));

        return chain;
      },
      gte: (col: string, val: unknown) => {
        predicates.push((row) =>
          col in row && row[col] !== null && row[col] !== undefined
            ? String(row[col]) >= String(val)
            : false,
        );

        return chain;
      },
      lt: (col: string, val: unknown) => {
        predicates.push((row) =>
          col in row && row[col] !== null && row[col] !== undefined
            ? String(row[col]) < String(val)
            : false,
        );

        return chain;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orders.push([col, opts?.ascending ?? true]);

        return chain;
      },
      limit: () => chain,
      range: (from: number, to: number) => {
        rangeSlice = [from, to];

        return chain;
      },
      then(resolve: (v: { data: JsonObject[]; error: null }) => void) {
        let filtered = rows.filter((row) => predicates.every((fn) => fn(row)));

        if (orders.length > 0) {
          filtered = [...filtered].sort((a, b) => {
            for (const [col, asc] of orders) {
              const av = String(a[col] ?? "");
              const bv = String(b[col] ?? "");

              if (av !== bv) {
                const ascending = av < bv ? -1 : 1;

                return asc ? ascending : -ascending;
              }
            }

            return 0;
          });
        }

        if (rangeSlice) {
          filtered = filtered.slice(rangeSlice[0], rangeSlice[1] + 1);
        }

        resolve({ data: filtered, error: null });
      },
    };

    return chain;
  };

  return {
    from: vi.fn((table: string) => {
      if (table === "support_conversations") {
        return query(data.conversations);
      }

      if (table === "support_messages") {
        return query(data.messages);
      }

      if (table === "support_labels") {
        return query(data.labels);
      }

      if (table === "support_business_hours") {
        return query(data.businessHours);
      }

      return query([]);
    }),
  };
}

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

function run(queryString: string, headers?: Record<string, string>) {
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

  const request = new Request(
    `http://localhost/api/admin/support/reports/export?${queryString}`,
    { headers: headers ?? { "sec-fetch-site": "same-origin" } },
  );

  return GET({
    auth,
    request,
    audit: createAuditLogger(auth as never),
    requestId: "req-support-export-1",
    sessionClient: makeSessionClient(),
  } as never);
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
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ status: 500 }),
      expect.any(Object),
    );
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
