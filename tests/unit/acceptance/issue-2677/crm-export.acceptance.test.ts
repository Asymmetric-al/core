import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import { GET as mountedExport } from "../../../../apps/admin/app/api/admin/crm/reports/export/route";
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
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { loadFieldPolicies } from "../../../../packages/api/src/field-policies/reader";
import { getCurrentScope } from "@sentry/nextjs";
import {
  createAdminCrmReportExportHandler,
  GET,
} from "../../../../packages/api/src/admin/crm/reports/export";
import type { buildAdminCrmExportGroups } from "../../../../packages/api/src/admin/crm/reports/service";
import { staffReportAnswer } from "../../packages/api/admin/staff-report-document";
import { reportGroupRevision } from "../../../../packages/api/src/admin/crm/reports/report-revision";

const auditRpc = vi.fn();
const read = vi.fn<typeof buildAdminCrmExportGroups>();
const policy = vi.fn<() => Promise<ReturnType<typeof policies>>>();
const captureError = vi.spyOn(getCurrentScope(), "captureException");
const readPolicy = vi.fn(loadFieldPolicies);
const freshProof = vi.fn<(tenantId: string) => void>();

function policies(
  surface: string,
  recordType: string,
  rows: { fieldKey: string }[],
) {
  return rows.map(({ fieldKey }) => ({
    surface,
    record_type: recordType,
    field_key: fieldKey,
    tenant_id: null,
    visible: true,
    editable: false,
    exportable: true,
    sensitivity_category: "public",
  }));
}

const auditUrl = vi.hoisted(() => {
  const url = "https://crm-export.example.test";
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "crm-export-audit-fixture");

  return url;
});

stubSupabasePublicEnv(auditUrl, "test-anon-key");

const session = createServerClient<Database>(auditUrl, "test-anon-key", {
  cookies: { getAll: () => [] },
});

function hasSessionMethods(
  value: unknown,
): value is Pick<typeof session, "rpc" | "from"> {
  return (
    typeof value === "object" &&
    value !== null &&
    "rpc" in value &&
    value.rpc === session.rpc &&
    "from" in value &&
    value.from === session.from
  );
}

const prototype = Reflect.getPrototypeOf(session);

if (!hasSessionMethods(prototype)) {
  throw new Error("Session methods unavailable");
}

type ObservedRpc = "check_staff_session" | "staff_giving_report_snapshot";

type ExportRpc = {
  [Name in ObservedRpc]: typeof session.rpc<
    Name,
    Database["public"]["Functions"][Name]["Args"]
  >;
}[ObservedRpc];

const rpc = vi.spyOn<{ rpc: ExportRpc }, "rpc">(prototype, "rpc");
const from = vi.spyOn(prototype, "from");

function verifiedSession() {
  const index = rpc.mock.calls.findIndex(
    ([name]) => name === "check_staff_session",
  );

  const caller = rpc.mock.contexts[index];

  if (caller === undefined || caller === null) {
    throw new Error("Missing staff session proof");
  }

  return caller;
}

const tenant = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const assignment = "33333333-3333-4333-8333-333333333333";

const emptyReport = (body: unknown) => staffReportAnswer({}, body);
let reportAnswer = emptyReport;

const unexpected: unknown[] = [];
let auditAvailable = false;

function installTransport(mounted = false) {
  const sent: string[] = [];
  const tenantId = mounted ? tenant : "tenant-1";
  const assignmentId = mounted ? assignment : "assignment-1";
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);

        const { origin, pathname, searchParams } = new URL(request.url);
        sent.push(`${request.method} ${pathname}`);

        if (
          origin === auditUrl &&
          request.headers.get("authorization") === "Bearer crm-session" &&
          request.headers.get("apikey") === "test-anon-key"
        ) {
          if (mounted) {
            if (request.method === "GET" && pathname === "/auth/v1/user") {
              return Response.json({ id: user });
            }

            if (
              request.method === "GET" &&
              pathname === "/rest/v1/profiles" &&
              searchParams.get("user_id") === `eq.${user}`
            ) {
              return Response.json({ id: user });
            }

            if (
              request.method === "POST" &&
              pathname === "/rest/v1/rpc/current_user_assignments"
            ) {
              return Response.json([
                {
                  id: assignment,
                  user_id: user,
                  tenant_id: tenant,
                  role: "staff",
                  staff_role: "finance",
                  is_tenant_admin: false,
                  updated_at: "1",
                },
              ]);
            }
          }

          if (
            request.headers.get("x-asym-tenant") !== tenantId ||
            request.headers.get("x-asym-assignment") !== assignmentId
          ) {
            throw new Error("Wrong CRM export scope");
          }

          if (
            mounted &&
            request.method === "POST" &&
            pathname === "/rest/v1/rpc/staff_giving_report_snapshot"
          ) {
            return reportAnswer(await request.json());
          }

          if (
            request.method === "POST" &&
            pathname === "/rest/v1/rpc/check_staff_session"
          ) {
            freshProof(
              z
                .object({ p_tenant_id: z.literal(tenantId) })
                .parse(await request.json()).p_tenant_id,
            );

            return Response.json({
              state: "active",
              user_id: mounted ? user : "user-1",
              session_id: "session-1",
              proof: "password",
            });
          }

          if (
            request.method === "GET" &&
            pathname === "/rest/v1/field_policies" &&
            searchParams.get("surface") === "eq.mission_control" &&
            searchParams.get("record_type") === "eq.crm_report_groups" &&
            searchParams.get("tenant_id") === "is.null"
          ) {
            return Response.json(await policy());
          }
        }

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

  return sent;
}

beforeEach(() => {
  auditRpc.mockReset();
  auditAvailable = false;
  installTransport();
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
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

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

  const request = new NextRequest(`http://localhost/api/crm/export?${query}`, {
    headers: {
      authorization: "Bearer crm-session",
      ...(headers ?? { "sec-fetch-site": "same-origin" }),
    },
  });

  expect(
    readFileSync("packages/api/src/admin/crm/reports/export.ts", "utf-8"),
  ).not.toContain("request-session-client");
  auditAvailable = true;

  return createAdminCrmReportExportHandler({
    readGroups: read,
    readPolicy,
    readAuth: async () => auth,
  })(request);
}

describe("governed CRM report export", () => {
  it("refuses the removed sync-failures slice as it refuses any unknown slice", async () => {
    vi.clearAllMocks();

    const removed = await run("slice=sync-failures");
    const unknown = await run("slice=regions");

    expect(removed.status).toBe(400);
    expect(unknown.status).toBe(removed.status);

    for (const call of [readPolicy, policy, read, auditRpc]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it.each<Record<string, string>>([
    {},
    { "sec-fetch-site": "cross-site", referer: "http://localhost/reports" },
    { referer: "https://other.example.test/reports" },
  ])("rejects %j before reading or writing", async (headers) => {
    vi.clearAllMocks();
    const response = await run("", headers);
    expect(response.status).toBe(403);

    for (const call of [read, readPolicy, policy, auditRpc]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("audits only session identity and safe metadata; withholds the CSV if audit fails (D-18: AL-2677 WP4b Wave 3: export audit goes through record_export_audit)", async () => {
    read.mockResolvedValue({
      slice: "donors",
      rows: [],
      search: "sensitive-filter",
    });

    policy.mockResolvedValue(
      policies("mission_control", "crm_report_groups", [{ fieldKey: "label" }]),
    );
    auditRpc
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: "private detail" } });
    const query = "actorId=forged&q=sensitive-filter";
    const success = await run(query, { referer: "http://localhost/reports" });
    expect(success.status).toBe(200);
    const caller = verifiedSession();
    expect(readPolicy.mock.calls[0]?.[0].sessionClient).toBe(caller);

    expect(policy).toHaveBeenCalledOnce();
    expect(readPolicy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sessionClient: caller,
        surface: "mission_control",
        recordType: "crm_report_groups",
      }),
    );
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({ sessionClient: caller }),
    );
    expect(read.mock.calls[0]?.[0].sessionClient).toBe(caller);
    expect(freshProof).toHaveBeenCalledExactlyOnceWith("tenant-1");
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

    const { requestId } = z
      .object({ requestId: z.uuid() })
      .parse(await refused.clone().json());

    const extra: unknown = expect.objectContaining({ requestId });

    expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
      captureContext: {
        extra,
        tags: { request_id: requestId },
      },
    });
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
          amounts: [
            {
              currency: "USD",
              amountCents: 500,
              giftCount: 1,
              donorCount: 1,
              lastGiftAt: "2026-05-01T00:00:00.000Z",
            },
          ],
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
      amounts: [
        {
          currency: "USD",
          amountCents: 500,
          giftCount: 1,
          donorCount: 1,
          lastGiftAt: "2026-05-01T00:00:00.000Z",
        },
      ],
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
    const extra: unknown = expect.objectContaining({ status: 500 });
    const tags: unknown = expect.any(Object);

    expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
      captureContext: { extra, tags },
    });
  });

  it("does not audit or download without exportable policy rows", async () => {
    vi.clearAllMocks();
    policy.mockResolvedValue(
      policies("mission_control", "crm_report_groups", []),
    );
    read.mockResolvedValue({ slice: "donors", rows: [], search: null });
    const response = await run("");
    expect(response.status).toBe(500);
    expect(auditRpc).not.toHaveBeenCalled();
  });
});

function mountedRequest() {
  return new NextRequest(
    "http://localhost/api/admin/crm/reports/export?slice=donors",
    {
      headers: {
        authorization: "Bearer crm-session",
        "x-asym-role-class": "staff",
        "x-asym-tenant": tenant,
        "x-asym-assignment": assignment,
        "sec-fetch-site": "same-origin",
      },
    },
  );
}

async function mountedDownload(
  auditError: { message: string } | null,
  answer = emptyReport,
) {
  reportAnswer = answer;
  expect(mountedExport).toBe(GET);
  const sent = installTransport(true);
  auditAvailable = true;
  policy.mockResolvedValue(
    policies("mission_control", "crm_report_groups", [{ fieldKey: "label" }]),
  );
  auditRpc.mockResolvedValueOnce({ error: auditError });

  const response = await mountedExport(mountedRequest());

  expect(sent).toContain("GET /auth/v1/user");
  expect(
    sent.filter((request) =>
      /donations|donors|funds|posted_gift/.test(request),
    ),
  ).toEqual([]);
  expect(freshProof).toHaveBeenCalledExactlyOnceWith(tenant);
  const caller = verifiedSession();

  const policyRead = from.mock.calls
    .map(([name]): string => name)
    .indexOf("field_policies");

  expect(from.mock.contexts[policyRead]).toBe(caller);

  const reports = rpc.mock.calls.flatMap(([name], index) =>
    name === "staff_giving_report_snapshot" ? index : [],
  );

  expect(reports).toHaveLength(1);
  expect(rpc.mock.contexts[reports[0] ?? -1]).toBe(caller);
  expect(policy).toHaveBeenCalledOnce();
  expect(auditRpc).toHaveBeenCalledOnce();
  expect(auditRpc.mock.calls[0]?.[0]).toBe("record_export_audit");
  expect(auditRpc.mock.calls[0]?.[1]).toMatchObject({
    p_actor_user_id: user,
    p_membership_id: assignment,
    p_action: "crm_export_created",
    p_details: { rowCount: answer === emptyReport ? 0 : 4000 },
  });

  return response;
}

describe("mounted CRM report export", () => {
  it("says the period is too large when the report runs out of time, and audits nothing", async () => {
    expect(mountedExport).toBe(GET);
    vi.clearAllMocks();
    installTransport(true);
    reportAnswer = () =>
      Response.json(
        {
          code: "57014",
          message: "canceling statement due to statement timeout",
          details: null,
          hint: null,
        },
        { status: 400 },
      );
    policy.mockResolvedValue(
      policies("mission_control", "crm_report_groups", [{ fieldKey: "label" }]),
    );

    const response = await mountedExport(mountedRequest());

    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).not.toContain("csv");
    await expect(response.json()).resolves.toMatchObject({
      error:
        "This period holds too much giving to add up at once. Choose a shorter period.",
    });
    expect(auditRpc).not.toHaveBeenCalled();
    expect(captureError).not.toHaveBeenCalled();
  });

  it("sends a long file whole", async () => {
    const donors = Array.from({ length: 4000 }, (_, index) => ({
      id: `donor-${index}`,
      name: `Zo\u00EB Giver ${index} of a long list of givers`,
    }));

    const response = await mountedDownload(null, (body) =>
      staffReportAnswer(
        {
          donors,
          donations: donors.map(({ id }) => ({
            id: `gift-${id}`,
            donor_id: id,
            amount: 100,
            currency: "usd",
            gift_date: "2026-05-01",
            status: "completed",
          })),
        },
        body,
      ),
    );

    const bytes = new Uint8Array(await response.arrayBuffer());
    const lines = new TextDecoder().decode(bytes).split("\r\n");

    expect(bytes.byteLength).toBeGreaterThan(128 * 1024);
    expect(lines).toHaveLength(4001);
    expect(new Set(lines.slice(1))).toEqual(
      new Set(donors.map(({ name }) => `"${name}"`)),
    );
  });

  it("reads policy and gifts with the verified caller and audits the CSV", async () => {
    const response = await mountedDownload(null);
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain('"label"');
  });

  it("withholds the CSV when the mounted audit fails", async () => {
    const response = await mountedDownload({ message: "audit unavailable" });
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).not.toContain("csv");
    await expect(response.text()).resolves.not.toMatch(
      /private detail|audit unavailable/,
    );
  });
});
