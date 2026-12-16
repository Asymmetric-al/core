import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as summaryGET } from "../../../../../packages/api/src/admin/contributions/summary";

const routeMocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  createRequestSessionClient: vi.fn(),
  requestCarriesSupabaseSession: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: routeMocks.getAuthContext,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: routeMocks.getAdminClient,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createRequestSessionClient: routeMocks.createRequestSessionClient,
    requestCarriesSupabaseSession: routeMocks.requestCarriesSupabaseSession,
  }),
);

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "99999999-9999-4999-8999-999999999999";
const ASSIGNMENT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

function staff(tenantId: string, staffRole = "finance") {
  return {
    userId: USER,
    email: null,
    tenantId,
    role: "staff",
    memberships: [
      {
        tenantId,
        role: "staff",
        staffRole,
        isTenantAdmin: false,
        isActive: true,
      },
    ],
    assignment: {
      assignmentId: ASSIGNMENT,
      userId: USER,
      tenantId,
      membershipRole: "staff",
      staffRole,
      isTenantAdmin: false,
      revision: "2026-11-19T00:00:00Z",
    },
    assignmentDenial: null,
    profileId: USER,
    isAuthenticated: true,
  };
}

function donorOf(tenantId: string) {
  const context = staff(tenantId);

  return {
    ...context,
    role: "donor",
    memberships: [
      {
        tenantId,
        role: "donor",
        staffRole: null,
        isTenantAdmin: false,
        isActive: true,
      },
    ],
    assignment: {
      ...context.assignment,
      membershipRole: "donor",
      staffRole: null,
    },
  };
}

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

afterEach(() => {
  vi.clearAllMocks();
});

const request = () =>
  new NextRequest("http://localhost:3030/api/admin/contributions/summary");

describe("GET /api/admin/contributions/summary on the caller's session (AL-2681 P1-7)", () => {
  it("calls staff_contributions_summary once with no argument on the session client and never reaches the service-role client", async () => {
    const session = sessionFor(TENANT_A);
    routeMocks.getAuthContext.mockResolvedValue(staff(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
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
    routeMocks.getAuthContext.mockResolvedValue(staff(TENANT_B));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
    routeMocks.createRequestSessionClient.mockResolvedValue(sessionB);

    const response = await summaryGET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      totalReceived: 9000,
    });
    expect(JSON.stringify(sessionB.rpc.mock.calls)).not.toContain(TENANT_A);
  });

  it("refuses a request without a Supabase session with 401 SESSION_REQUIRED and reads nothing", async () => {
    routeMocks.getAuthContext.mockResolvedValue(staff(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(false);

    const response = await summaryGET(request());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_REQUIRED",
    });
    expect(routeMocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("refuses a donor assignment, which holds no admin.gifts.manage, before any read", async () => {
    routeMocks.getAuthContext.mockResolvedValue(donorOf(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);

    const response = await summaryGET(request());

    expect(response.status).toBe(403);
    expect(routeMocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("surfaces a refusal of the database reader as an error, never as zero figures", async () => {
    routeMocks.getAuthContext.mockResolvedValue(staff(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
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
      routeMocks.getAuthContext.mockResolvedValue(staff(TENANT_A));
      routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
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
    routeMocks.getAuthContext.mockResolvedValue(staff(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
    routeMocks.createRequestSessionClient.mockResolvedValue({
      rpc: vi.fn(async () => ({ data, error: null })),
    });

    const response = await summaryGET(request());

    expect(response.status).toBe(500);
  });

  it("preserves zero, negative, fractional, stringified numeric/bigint figures, and empty summary rows", async () => {
    routeMocks.getAuthContext.mockResolvedValue(staff(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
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
