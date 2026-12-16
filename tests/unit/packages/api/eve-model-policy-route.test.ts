import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminClientMock = vi.fn();
const getAuthContextMock = vi.fn();
const requireRoleMock = vi.fn();
const createAuditLoggerMock = vi.fn();
const canManageMock = vi.fn();

const loadPoliciesMock =
  vi.fn<
    () => ReturnType<
      typeof import("../../../../packages/api/src/eve/model-policy/store").loadEveModelPolicies
    >
  >();

const loadOverridesMock =
  vi.fn<
    () => ReturnType<
      typeof import("../../../../packages/api/src/eve/model-policy/store").loadActiveEveModelBudgetOverrides
    >
  >();

const createDraftMock = vi.fn();
const evaluateDraftMock = vi.fn();
const activateMock = vi.fn();
const rollbackMock = vi.fn();
const createOverrideMock = vi.fn();

/** AL-2675 (WP2c): the shared operator check, on the caller's own session client. */
const operatorRpcMock = vi.fn();

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({ rpc: operatorRpcMock }),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: createAuditLoggerMock,
}));

vi.mock("../../../../packages/api/src/eve/model-policy/permissions", () => ({
  canManageEveModelPolicy: canManageMock,
}));

vi.mock("../../../../packages/api/src/eve/model-policy/store", () => ({
  loadEveModelPolicies: loadPoliciesMock,
  loadActiveEveModelBudgetOverrides: loadOverridesMock,
  loadEveModelPolicyCatalog: async () => ({
    policies: await loadPoliciesMock(),
    budgetOverrides: await loadOverridesMock(),
  }),
}));

vi.mock("../../../../packages/api/src/eve/model-policy/control", () => ({
  createEveModelPolicyDraft: createDraftMock,
  evaluateEveModelPolicyDraft: evaluateDraftMock,
  activateEveModelPolicy: activateMock,
  rollbackEveModelPolicy: rollbackMock,
  createEveModelBudgetOverride: createOverrideMock,
}));

/** A signed-in request: it carries the Supabase session cookie (review WC3). */
function request(method = "GET", body?: unknown): NextRequest {
  const headers = new Headers({ cookie: "__Host-sb-127-auth-token=session" });

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest(
    "https://admin.example.test/api/admin/eve/model-policy",
    {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
    },
  );
}

describe("Eve model-policy admin route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAdminClientMock.mockReturnValue({
      client: { from: vi.fn() },
      error: null,
    });
    getAuthContextMock.mockResolvedValue({
      userId: "user_1",
      email: "admin@example.com",
      tenantId: "tenant_1",
      role: "admin",
      memberships: [],
      assignment: {
        assignmentId: "assignment_1",
        tenantId: "tenant_1",
        userId: "user_1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: true,
        revision: "1",
      },
      profileId: "profile_1",
      isAuthenticated: true,
    });
    createAuditLoggerMock.mockReturnValue({});
    operatorRpcMock.mockResolvedValue({
      data: { operator_id: "user_1" },
      error: null,
    });
    canManageMock.mockResolvedValue(true);
    loadPoliciesMock.mockResolvedValue([]);
    loadOverridesMock.mockResolvedValue([]);
  });

  it("returns the read model and dedicated permission status", async () => {
    const { GET } =
      await import("../../../../packages/api/src/eve/model-policy/route");

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(requireRoleMock).toHaveBeenCalledOnce();
    expect(operatorRpcMock).toHaveBeenCalledWith("platform_operator_session");
    expect(canManageMock).toHaveBeenCalledWith(
      expect.objectContaining({ platformOperator: true }),
    );
    await expect(response.json()).resolves.toEqual({
      canManage: true,
      policies: [],
      budgetOverrides: [],
      requestId: expect.any(String),
    });
  });

  it("creates a valid platform policy draft", async () => {
    const { createDefaultEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/schema");

    createDraftMock.mockResolvedValue("00000000-0000-4000-8000-000000000004");

    const { POST } =
      await import("../../../../packages/api/src/eve/model-policy/route");

    const response = await POST(
      request("POST", { policy: createDefaultEveModelPolicy() }),
    );

    expect(response.status).toBe(201);
    expect(createDraftMock).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({ profileId: "profile_1" }),
        policy: expect.objectContaining({ scope: "platform" }),
      }),
    );
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        mutation: {
          action: "draft",
          policyId: "00000000-0000-4000-8000-000000000004",
        },
      }),
    );
  });

  it("passes a confirmed platform operator to the permission and the commands (WP2c)", async () => {
    operatorRpcMock.mockResolvedValue({
      data: { operator_id: "user_1" },
      error: null,
    });

    const { createDefaultEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/schema");

    createDraftMock.mockResolvedValue("00000000-0000-4000-8000-000000000004");

    const { POST } =
      await import("../../../../packages/api/src/eve/model-policy/route");

    const response = await POST(
      request("POST", { policy: createDefaultEveModelPolicy() }),
    );

    expect(response.status).toBe(201);
    expect(operatorRpcMock).toHaveBeenCalledOnce();
    expect(createDraftMock).toHaveBeenCalledWith(
      expect.objectContaining({ platformOperator: true }),
    );
    expect(canManageMock).toHaveBeenCalledWith(
      expect.objectContaining({ platformOperator: true }),
    );
  });

  it("answers an emergency allowance with the identity it was applied under, its receipt (R1)", async () => {
    const overrideId = "00000000-0000-4000-8000-000000000010";
    createOverrideMock.mockResolvedValue(overrideId);

    const { PATCH } =
      await import("../../../../packages/api/src/eve/model-policy/route");

    const response = await PATCH(
      request("PATCH", {
        action: "override_budget",
        overrideId,
        policyId: "00000000-0000-4000-8000-000000000004",
        scopeType: "role",
        scopeId: "agent",
        additionalInputTokens: 0,
        additionalOutputTokens: 0,
        additionalRequests: 10,
        additionalUsdMicros: 1_000_000,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        reason: "Bounded review allowance",
      }),
    );

    expect(response.status).toBe(200);
    expect(createOverrideMock).toHaveBeenCalledWith(
      expect.objectContaining({ overrideId }),
    );
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({
        mutation: { action: "override_budget", overrideId },
      }),
    );
  });

  it("refuses every method to a tenant administrator who is not a confirmed operator (ADR-0241)", async () => {
    operatorRpcMock.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message: "platform: the caller is not a platform operator",
      },
    });

    const { createDefaultEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/schema");

    const { GET, PATCH, POST } =
      await import("../../../../packages/api/src/eve/model-policy/route");

    expect((await GET(request())).status).toBe(403);
    expect(
      (await POST(request("POST", { policy: createDefaultEveModelPolicy() })))
        .status,
    ).toBe(403);
    expect(
      (
        await PATCH(
          request("PATCH", {
            action: "rollback",
            expectedActivePolicyId: "00000000-0000-4000-8000-000000000004",
          }),
        )
      ).status,
    ).toBe(403);
    expect(canManageMock).not.toHaveBeenCalled();
    expect(loadPoliciesMock).not.toHaveBeenCalled();
    expect(createDraftMock).not.toHaveBeenCalled();
    expect(rollbackMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown model-policy action before mutation", async () => {
    const { PATCH } =
      await import("../../../../packages/api/src/eve/model-policy/route");

    const response = await PATCH(
      request("PATCH", { action: "prompt_activate", policyId: "model" }),
    );

    expect(response.status).toBe(400);
    expect(evaluateDraftMock).not.toHaveBeenCalled();
    expect(activateMock).not.toHaveBeenCalled();
    expect(rollbackMock).not.toHaveBeenCalled();
    expect(createOverrideMock).not.toHaveBeenCalled();
  });
});
