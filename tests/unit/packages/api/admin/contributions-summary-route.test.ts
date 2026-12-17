import { administrator, callerFetch } from "./organization-funds-fixture";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../../../packages/auth/e2e-auth";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { NextRequest } from "next/server";
import { afterEach, aroundEach, describe, expect, it, vi } from "vitest";
import { GET as summaryGET } from "../../../../../packages/api/src/admin/contributions/summary";

const routeMocks = vi.hoisted(() => ({
  getAdminClient: vi.fn(() => {
    throw new Error("Forbidden service client");
  }),
  createRequestSessionClient: vi.fn(),
}));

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
        async (url) => {
          throw new Error(`Unexpected caller request ${url.pathname}`);
        },
        "contributions-fixture",
      ),
    ),
  );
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

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createRequestSessionClient: routeMocks.createRequestSessionClient,
  }),
);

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

function sessionFor(tenantId: string) {
  const rpc = vi.fn(async (...args: unknown[]) => {
    if (args[0] !== "staff_contributions_summary" || args.length !== 1) {
      return {
        data: null,
        error: { code: "PGRST202", message: "no such function" },
      };
    }

    return { data: [FIGURES.get(tenantId)], error: null };
  });

  const from = vi.fn(() => {
    throw new Error("the summary reads no table");
  });

  return { rpc, from };
}

const request = (role = "staff") =>
  new NextRequest("http://localhost:3030/api/admin/contributions/summary", {
    headers: {
      authorization: "Bearer contributions-fixture",
      "x-asym-role-class": role,
    },
  });

describe("GET /api/admin/contributions/summary on the caller's session (AL-2681 P1-7)", () => {
  it("calls staff_contributions_summary once with no argument on the session client and never reaches the service-role client", async () => {
    const session = sessionFor(TENANT_A);
    useCaller(TENANT_A);
    routeMocks.createRequestSessionClient.mockResolvedValue(session);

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
    expect(session.rpc.mock.calls).toEqual([["staff_contributions_summary"]]);
    expect(session.from).not.toHaveBeenCalled();
    expect(routeMocks.createRequestSessionClient).toHaveBeenCalledWith(
      expect.anything(),
      { tenantId: TENANT_A, assignmentId: ASSIGNMENT },
    );
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("answers each organization's staff their own figures only: the organization comes from the session, never a parameter", async () => {
    const sessionB = sessionFor(TENANT_B);
    useCaller(TENANT_B);
    routeMocks.createRequestSessionClient.mockResolvedValue(sessionB);

    const response = await summaryGET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      totalReceived: 9000,
    });
    expect(JSON.stringify(sessionB.rpc.mock.calls)).not.toContain(TENANT_A);
  });

  it("refuses a request without a Supabase session with 401 SESSION_REQUIRED and reads nothing", async () => {
    const response = await summaryGET(await sessionlessRequest("/summary"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_REQUIRED",
    });
    expect(routeMocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("refuses a donor assignment, which holds no admin.gifts.manage, before any read", async () => {
    useCaller(TENANT_A, "donor");

    const response = await summaryGET(request("donor"));

    expect(response.status).toBe(403);
    expect(routeMocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("surfaces a refusal of the database reader as an error, never as zero figures", async () => {
    useCaller(TENANT_A);
    routeMocks.createRequestSessionClient.mockResolvedValue({
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "42501", message: "permission denied" },
      })),
    });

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
      useCaller(TENANT_A);
      routeMocks.createRequestSessionClient.mockResolvedValue({
        rpc: vi.fn(async () => ({
          data: [
            {
              total_received: total,
              successful_count: 3,
              pending_amount: 80,
              pending_count: 2,
              average_gift: 50.83,
              recurring_count: 1,
            },
          ],
          error: null,
        })),
      });

      const response = await summaryGET(request());

      expect(response.status).toBe(500);
    },
  );

  it.each([
    { data: [null] },
    { data: [{ total_received: 1200 }] },
    { data: [{ ...defined(FIGURES.get(TENANT_A)), recurring_count: false }] },
  ])("rejects an incomplete or invalid summary row %j", async ({ data }) => {
    useCaller(TENANT_A);
    routeMocks.createRequestSessionClient.mockResolvedValue({
      rpc: vi.fn(async () => ({ data, error: null })),
    });

    const response = await summaryGET(request());

    expect(response.status).toBe(500);
  });

  it("preserves zero, negative, fractional, stringified numeric/bigint figures, and empty summary rows", async () => {
    useCaller(TENANT_A);
    routeMocks.createRequestSessionClient.mockResolvedValue({
      rpc: vi.fn(async () => ({
        data: [
          {
            total_received: "15250",
            successful_count: "0",
            pending_amount: "-250",
            pending_count: 0,
            average_gift: "50.83",
            recurring_count: "3",
          },
        ],
        error: null,
      })),
    });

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

    routeMocks.createRequestSessionClient.mockResolvedValue({
      rpc: vi.fn(async () => ({
        data: [],
        error: null,
      })),
    });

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
