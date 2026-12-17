import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import { GoTrueClient } from "@supabase/supabase-js";
import { isNumeric } from "../../../../../packages/auth/guards";
import { SupabaseClient } from "../../../../../node_modules/@supabase/supabase-js/dist/index.cjs";
import { administrator, callerFetch } from "./organization-funds-fixture";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../../../packages/auth/e2e-auth";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  aroundEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET as summaryGET } from "../../../../../packages/api/src/admin/contributions/summary";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

const routeMocks = {
  getAdminClient: vi.fn(() => {
    throw new Error("Forbidden service client");
  }),
  sessionScope:
    vi.fn<
      (
        request: Request,
        scope: { tenantId: string | null; assignmentId: string | null },
      ) => void
    >(),
};

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

function useCaller(tenantId: string, role: "staff" | "donor" = "staff") {
  const summary = vi.fn<() => Response>(() =>
    Response.json([defined(FIGURES.get(tenantId))]),
  );

  const rpc = vi.spyOn(SupabaseClient.prototype, "rpc");
  const from = vi.spyOn(SupabaseClient.prototype, "from");
  vi.stubGlobal(
    "fetch",
    checkedFetch(
      callerFetch(
        {
          ...administrator,
          assignmentId: ASSIGNMENT,
          userId: USER,
          tenantId,
          profileId: USER,
          email: null,
          role,
          staffRole: role === "staff" ? "finance" : null,
          isTenantAdmin: false,
          revision: "2026-11-19T00:00:00Z",
        },
        async (url, request) => {
          if (
            request.method !== "POST" ||
            url.pathname !== "/rest/v1/rpc/staff_contributions_summary" ||
            (await request.text()) !== "{}"
          ) {
            throw new Error(`Unexpected caller request ${url.pathname}`);
          }

          routeMocks.sessionScope(request, {
            tenantId: request.headers.get("x-asym-tenant"),
            assignmentId: request.headers.get("x-asym-assignment"),
          });

          return summary();
        },
        "contributions-fixture",
      ),
    ),
  );

  return { rpc, from, summary };
}

async function sessionlessRequest(path: string) {
  vi.stubEnv("E2E_AUTH_BYPASS", "1");

  const cookie = await createE2EAuthCookieValue({
    userId: USER,
    tenantId: TENANT_A,
    role: "staff",
    profileId: USER,
    memberships: [
      {
        id: ASSIGNMENT,
        tenantId: TENANT_A,
        role: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
      },
    ],
  });

  return new NextRequest(
    `http://localhost:3030/api/admin/contributions${path}`,
    {
      headers: {
        cookie: `${E2E_AUTH_COOKIE_NAMES.admin}=${cookie}`,
        "x-asym-role-class": "staff",
      },
    },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

aroundEach(async (run) => {
  await runWithOperationResources(
    { createAuditLogger, getAdminClient: routeMocks.getAdminClient },
    run,
  );
});

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "99999999-9999-4999-8999-999999999999";
const ASSIGNMENT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

const FIGURES = new Map([
  [
    TENANT_A,
    {
      total_received: 152.5,
      successful_count: 3,
      pending_amount: 80,
      pending_count: 2,
      average_gift: 50.83,
      recurring_count: 1,
    },
  ],
  [
    TENANT_B,
    {
      total_received: 9000,
      successful_count: 9,
      pending_amount: 900,
      pending_count: 9,
      average_gift: 1000,
      recurring_count: 9,
    },
  ],
]);

const request = (role = "staff") =>
  new NextRequest("http://localhost:3030/api/admin/contributions/summary", {
    headers: {
      authorization: "Bearer contributions-fixture",
      "x-asym-role-class": role,
    },
  });

describe("GET /api/admin/contributions/summary on the caller's session (AL-2681 P1-7)", () => {
  it("calls staff_contributions_summary once with no argument on the session client and never reaches the service-role client", async () => {
    const clients = vi.spyOn(GoTrueClient.prototype, "onAuthStateChange");
    const session = useCaller(TENANT_A);

    const response = await summaryGET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      totalReceived: 152.5,
      successfulCount: 3,
      pendingAmount: 80,
      pendingCount: 2,
      averageGift: 50.83,
      recurringCount: 1,
    });
    expect(new Set(clients.mock.contexts).size).toBe(2);
    expect(session.rpc.mock.calls).toEqual([["staff_contributions_summary"]]);
    expect(session.from).not.toHaveBeenCalled();
    expect(routeMocks.sessionScope).toHaveBeenCalledWith(expect.anything(), {
      tenantId: TENANT_A,
      assignmentId: ASSIGNMENT,
    });
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("answers each organization's staff their own figures only: the organization comes from the session, never a parameter", async () => {
    const sessionB = useCaller(TENANT_B);

    const response = await summaryGET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      totalReceived: 9000,
    });
    expect(JSON.stringify(sessionB.rpc.mock.calls)).not.toContain(TENANT_A);
  });

  it("refuses a request without a Supabase session with 401 SESSION_REQUIRED and reads nothing", async () => {
    const session = vi.spyOn(GoTrueClient.prototype, "onAuthStateChange");
    const response = await summaryGET(await sessionlessRequest("/summary"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_REQUIRED",
    });
    expect(new Set(session.mock.contexts).size).toBe(1);
    expect(routeMocks.sessionScope).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("refuses a donor assignment, which holds no admin.gifts.manage, before any read", async () => {
    const session = vi.spyOn(GoTrueClient.prototype, "onAuthStateChange");
    useCaller(TENANT_A, "donor");

    const response = await summaryGET(request("donor"));

    expect(response.status).toBe(403);
    expect(new Set(session.mock.contexts).size).toBe(1);
    expect(routeMocks.sessionScope).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("surfaces a refusal of the database reader as an error, never as zero figures", async () => {
    const { summary } = useCaller(TENANT_A);
    summary.mockReturnValueOnce(
      Response.json(
        { code: "42501", message: "permission denied" },
        { status: 403 },
      ),
    );

    const response = await summaryGET(request());

    expect(response.status).toBe(500);
  });

  it.each([
    "garbled",
    "",
    "   ",
    true,
    { cents: 123 },
    "1e999",
    "0x10",
    "12c",
    null,
    [12],
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])(
    "rejects an invalid total %j (case %#) instead of reporting zero gifts",
    async (total) => {
      const { rpc, summary } = useCaller(TENANT_A);

      if (isNumeric(total) && !Number.isFinite(total)) {
        rpc.mockImplementationOnce(function decodedSummary(
          this: SupabaseClient,
          ...args
        ) {
          const query = this.schema("public").rpc(...args);

          const result = Promise.resolve({
            success: true as const,
            status: 200,
            statusText: "OK",
            count: null,
            error: null,
            data: [
              { ...defined(FIGURES.get(TENANT_A)), total_received: total },
            ],
          });

          vi.spyOn(query, "then").mockImplementation(result.then.bind(result));

          return query;
        });
      } else {
        summary.mockReturnValueOnce(
          Response.json([
            { ...defined(FIGURES.get(TENANT_A)), total_received: total },
          ]),
        );
      }

      const response = await summaryGET(request());

      expect(rpc).toHaveBeenCalledExactlyOnceWith(
        "staff_contributions_summary",
      );
      expect(response.status).toBe(500);
    },
  );

  it.each([
    { data: [null] },
    { data: [{ total_received: 1200 }] },
    { data: [{ ...defined(FIGURES.get(TENANT_A)), recurring_count: false }] },
  ])("rejects an incomplete or invalid summary row %j", async ({ data }) => {
    const { summary } = useCaller(TENANT_A);
    summary.mockReturnValueOnce(Response.json(data));

    const response = await summaryGET(request());

    expect(response.status).toBe(500);
  });

  it("preserves zero, negative, fractional, stringified numeric/bigint figures, and empty summary rows", async () => {
    const { summary } = useCaller(TENANT_A);
    summary.mockReturnValueOnce(
      Response.json([
        {
          total_received: "15250",
          successful_count: "0",
          pending_amount: "-250",
          pending_count: 0,
          average_gift: "50.83",
          recurring_count: "3",
        },
      ]),
    );

    const stringifiedResponse = await summaryGET(request());

    expect(stringifiedResponse.status).toBe(200);
    await expect(stringifiedResponse.json()).resolves.toEqual({
      totalReceived: 15_250,
      successfulCount: 0,
      pendingAmount: -250,
      pendingCount: 0,
      averageGift: 50.83,
      recurringCount: 3,
    });

    summary.mockReturnValueOnce(Response.json([]));

    const emptyResponse = await summaryGET(request());

    expect(emptyResponse.status).toBe(200);
    await expect(emptyResponse.json()).resolves.toEqual({
      totalReceived: 0,
      successfulCount: 0,
      pendingAmount: 0,
      pendingCount: 0,
      averageGift: 0,
      recurringCount: 0,
    });
  });
});
