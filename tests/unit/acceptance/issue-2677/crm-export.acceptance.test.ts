import { z } from "zod";
import {
  afterEach,
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AuthenticatedContext } from "@asym/auth/context";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { captureError } from "@asym/lib/monitoring/sentry";
import { GET } from "../../../../packages/api/src/admin/crm/reports/export";
import { reportGroupRevision } from "../../../../packages/api/src/admin/crm/reports/report-revision";
import { policies } from "../../packages/api/projection/fixtures";

const { auditRpc, read, session, policy } = vi.hoisted(() => ({
  auditRpc: vi.fn(),
  read: vi.fn(),
  session: vi.fn(),
  policy: vi.fn(),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));

const auditUrl = vi.hoisted(() => {
  const url = "https://crm-export.example.test";
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "crm-export-audit-fixture");

  return url;
});

const unexpected: unknown[] = [];
let auditAvailable = false;

beforeEach(() => {
  auditAvailable = false;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);

        if (
          !auditAvailable ||
          request.method !== "POST" ||
          request.url !== `${auditUrl}/rest/v1/rpc/record_export_audit` ||
          request.headers.get("apikey") !== "crm-export-audit-fixture" ||
          request.headers.get("authorization") !==
            "Bearer crm-export-audit-fixture"
        ) {
          throw new Error("Unexpected CRM export transport");
        }

        auditAvailable = false;
        const body: unknown = await request.json();

        const result = z
          .object({ error: z.object({ message: z.string() }).nullable() })
          .parse(await auditRpc("record_export_audit", body));

        return result.error
          ? Response.json(result.error, { status: 400 })
          : Response.json(null);
      } catch (error) {
        unexpected.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new AggregateError(
      unexpected.splice(0),
      "Unexpected CRM export transport",
    );
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
});

vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
}));

vi.mock("../../../../packages/api/src/shared/request-session-client", () => ({
  createRequestSessionClient: session,
}));

vi.mock("../../../../packages/api/src/field-policies/reader", () => ({
  loadFieldPolicies: policy,
}));

vi.mock("../../../../packages/api/src/admin/crm/reports/service", () => ({
  buildAdminCrmReport: read,
  buildAdminCrmExportGroups: read,
}));

const caller = { kind: "caller" };

function run(
  query: string,
  headers?: Record<string, string>,
  staffRole: "finance" | "development" = "finance",
) {
  const auth: AuthenticatedContext = {
    email: null,
    profileId: "user-1",
    role: "staff",
    memberships: [
      {
        tenantId: "tenant-1",
        role: "staff",
        staffRole,
        isTenantAdmin: false,
        isActive: true,
      },
    ],
    isAuthenticated: true,
    tenantId: "tenant-1",
    userId: "user-1",
    assignment: {
      tenantId: "tenant-1",
      userId: "user-1",
      assignmentId: "assignment-1",
      revision: "1",
      membershipRole: "staff",
      staffRole,
      isTenantAdmin: false,
    },
  };

  const request = new Request(`http://localhost/api/crm/export?${query}`, {
    headers: headers ?? { "sec-fetch-site": "same-origin" },
  });

  auditAvailable = true;

  return GET({
    auth,
    request,
    audit: createAuditLogger(auth),
    requestId: "request-1",
    sessionClient: caller,
  } as never);
}

describe("governed CRM report export", () => {
  it("refuses sync failures without a classified export reference", async () => {
    vi.clearAllMocks();
    expect((await run("slice=sync-failures")).status).toBe(422);

    for (const call of [session, policy, read, auditRpc]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it.each([
    {},
    { "sec-fetch-site": "cross-site", referer: "http://localhost/reports" },
    { referer: "https://other.example.test/reports" },
  ] as Record<string, string>[])(
    "rejects %j before reading or writing",
    async (headers) => {
      vi.clearAllMocks();
      const response = await run("", headers);
      expect(response.status).toBe(403);

      for (const call of [read, session, policy, auditRpc]) {
        expect(call).not.toHaveBeenCalled();
      }
    },
  );

  it("audits only session identity and safe metadata; withholds the CSV if audit fails (D-18: AL-2677 WP4b Wave 3: export audit goes through record_export_audit)", async () => {
    read.mockResolvedValue({ slice: "donors", rows: [], revision: "1" });

    policy.mockResolvedValue(
      policies("mission_control", "crm_report_groups", [{ fieldKey: "label" }]),
    );
    auditRpc
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: "private detail" } });
    const query = "actorId=forged&q=sensitive-filter";
    const success = await run(query, { referer: "http://localhost/reports" });
    expect(success.status).toBe(200);
    expect(policy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionClient: caller }),
    );
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({ sessionClient: caller }),
    );
    expect(session).not.toHaveBeenCalled();
    await expect(success.text()).resolves.toContain('"label"');
    expect(auditRpc.mock.calls.at(-1)?.[0]).toBe("record_export_audit");
    expect(auditRpc.mock.calls.at(-1)?.[1]).toMatchObject({
      p_membership_id: "assignment-1",
      p_actor_user_id: "user-1",
      p_action: "crm_export_created",
      p_details: { rowCount: 0 },
    });
    expect(JSON.stringify(auditRpc.mock.calls.at(-1))).not.toMatch(
      /forged|sensitive-filter/,
    );
    const refused = await run(query);
    expect(refused.status).toBe(500);
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ requestId: "request-1" }),
      { request_id: "request-1" },
    );
    expect(refused.headers.get("content-type")).not.toContain("csv");
    await expect(refused.text()).resolves.not.toContain("private detail");
  });

  // Fix check G2: a donor whose name the audience may not see is counted in
  // the audit row, never named by a reference that resolves to them. Re-check
  // H1: the audit row is readable by every staff member of the tenant, so a
  // donor who explicitly chose anonymity is a count there whoever exports;
  // finance still sees the name in the file.
  it.each([
    ["development", false],
    ["finance", true],
  ] as const)(
    "records a donor who chose anonymity only as a count (%s audience)",
    async (staffRole, named) => {
      vi.clearAllMocks();

      const completeness = {
        complete: true,
        donationLimit: 100,
        includedGiftCount: 2,
      };

      const group = (id: string, label: string, anonymous: boolean) => {
        const row = {
          id,
          label,
          amountCents: 500,
          giftCount: 1,
          donorCount: 1,
          lastGiftAt: null,
          status: null,
          metadata: {},
        };

        return {
          anonymous,
          revision: reportGroupRevision({
            tenantId: "tenant-1",
            slice: "donors",
            groupId: `donors:${id}`,
            row,
            completeness,
            anonymous,
          }),
          tenant_id: "tenant-1",
          groupId: `donors:${id}`,
          completeness,
          row,
        };
      };

      read.mockResolvedValue({
        slice: "donors",
        search: null,
        rows: [
          group("donor-withheld-7f3c", "Quiet Giver", true),
          group("donor-named-1", "Ada Donor", false),
        ],
      });

      policy.mockResolvedValue(
        policies("mission_control", "crm_report_groups", [
          { fieldKey: "label" },
          { fieldKey: "gift_count" },
        ]),
      );
      auditRpc.mockResolvedValue({ error: null });

      const response = await run(
        "slice=donors",
        { "sec-fetch-site": "same-origin" },
        staffRole,
      );

      expect(response.status).toBe(200);
      const csv = await response.text();
      expect(csv.includes("Quiet Giver")).toBe(named);

      const stored = z
        .looseObject({ p_details: z.looseObject({}) })
        .parse(auditRpc.mock.calls.at(-1)?.[1]);

      expect(JSON.stringify(stored)).not.toContain("donor-withheld-7f3c");
      expect(stored.p_details).toMatchObject({
        groupIds: ["donors:donor-named-1"],
        anonymousGroups: 1,
        rowCount: 2,
      });
      expect(stored.p_details).not.toHaveProperty("withheldGroups");
    },
  );

  // Fix check G3: a group that fails its binding fails the export: no file,
  // no success audit row, a logged 500.
  it("fails the whole export when a group fails its binding", async () => {
    vi.clearAllMocks();

    const row = {
      id: "fund-1",
      label: "General Fund",
      amountCents: 500,
      giftCount: 1,
      donorCount: 1,
      lastGiftAt: null,
      status: null,
      metadata: {},
    };

    read.mockResolvedValue({
      slice: "funds",
      search: null,
      rows: [
        {
          anonymous: false,
          revision: "a-revision-of-other-values",
          tenant_id: "tenant-1",
          groupId: "funds:fund-1",
          completeness: {
            complete: true,
            donationLimit: 100,
            includedGiftCount: 1,
          },
          row,
        },
      ],
    });

    policy.mockResolvedValue(
      policies("mission_control", "crm_report_groups", [{ fieldKey: "label" }]),
    );
    auditRpc.mockResolvedValue({ error: null });
    const response = await run("slice=funds");
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).not.toContain("csv");
    expect(auditRpc).not.toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ status: 500 }),
      expect.any(Object),
    );
  });

  it("does not audit or download without exportable policy rows", async () => {
    vi.clearAllMocks();
    policy.mockResolvedValue(
      policies("mission_control", "crm_report_groups", []),
    );
    read.mockResolvedValue({ slice: "donors", rows: [] });
    const response = await run("");
    expect(response.status).toBe(500);
    expect(auditRpc).not.toHaveBeenCalled();
  });
});
