import { eveCookie, eveRequest, stubEveSession } from "./eve-route-fixture";
import { administrator } from "./admin/organization-funds-fixture";
import { z } from "zod";
import { createEveModelPolicyRoutes } from "../../../../packages/api/src/eve/model-policy/route";
import { canManageEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/permissions";
import { createDefaultEveModelPolicy as defaultPolicyDocument } from "../../../../packages/api/src/eve/model-policy/schema";
import {
  createEveModelPolicyDraft,
  evaluateEveModelPolicyDraft,
  activateEveModelPolicy,
  rollbackEveModelPolicy,
  createEveModelBudgetOverride,
} from "../../../../packages/api/src/eve/model-policy/control";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const canManageMock = vi.fn(canManageEveModelPolicy);

const loadPoliciesMock =
  vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >();

const createDraftMock = vi.fn(createEveModelPolicyDraft);
const evaluateDraftMock = vi.fn(evaluateEveModelPolicyDraft);
const activateMock = vi.fn(activateEveModelPolicy);
const rollbackMock = vi.fn(rollbackEveModelPolicy);
const createOverrideMock = vi.fn(createEveModelBudgetOverride);

/** AL-2675 (WP2c): the shared operator check, on the caller's own session client. */
const operatorRpcMock =
  vi.fn<(name: string) => Promise<{ data: unknown; error: unknown }>>();

const handlers = createEveModelPolicyRoutes({
  canManageEveModelPolicy: canManageMock,
  createEveModelPolicyDraft: createDraftMock,
  evaluateEveModelPolicyDraft: evaluateDraftMock,
  activateEveModelPolicy: activateMock,
  rollbackEveModelPolicy: rollbackMock,
  createEveModelBudgetOverride: createOverrideMock,
});

const GET = (req: NextRequest) => eveRequest(req, handlers.GET);
const POST = (req: NextRequest) => eveRequest(req, handlers.POST);
const PATCH = (req: NextRequest) => eveRequest(req, handlers.PATCH);

async function catalog(url: URL, call: Request) {
  const args: unknown = await call.json();

  if (url.pathname === "/rest/v1/rpc/platform_operator_session") {
    z.strictObject({}).parse(args);
    const { data, error } = await operatorRpcMock("platform_operator_session");

    return Response.json(error ?? data, { status: error === null ? 200 : 403 });
  }

  const name = url.pathname.slice("/rest/v1/rpc/".length);

  if (
    name !== "read_eve_model_policy_catalog" &&
    name !== "read_eve_model_policy_versions"
  ) {
    throw new Error(`Unexpected model policy command ${url.pathname}`);
  }

  const { data, error } = await loadPoliciesMock(name, args);

  return Response.json(error ?? data, { status: error === null ? 200 : 400 });
}

function policyRow(version: number) {
  return {
    id: `00000000-0000-4000-8000-${String(version).padStart(12, "0")}`,
    version,
    status: "draft",
    previous_policy_id: null,
    policy: defaultPolicyDocument(),
    policy_hash: "a".repeat(64),
    eval_status: "not_evaluated",
    eval_summary: null,
    evaluated_at: null,
    activated_at: null,
    created_by_profile_id: "00000000-0000-4000-8000-000000000003",
    created_at: "2026-07-17T11:00:00.000Z",
  };
}

/** A signed-in request: it carries the Supabase session cookie (review WC3). */
function request(method = "GET", body?: unknown, search = ""): NextRequest {
  const headers = new Headers({
    cookie: eveCookie(administrator.userId),
    "x-asym-role-class": "staff",
  });

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest(
    `https://admin.example.test/api/admin/eve/model-policy${search}`,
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
    stubEveSession(administrator, catalog);
    operatorRpcMock.mockResolvedValue({
      data: { operator_id: administrator.userId },
      error: null,
    });

    loadPoliciesMock.mockResolvedValue({
      data: { policies: [], budget_overrides: [] },
      error: null,
    });
  });

  it("requires tenant administration before checking model-policy permissions", async () => {
    stubEveSession({ ...administrator, isTenantAdmin: false }, catalog);
    expect((await GET(request())).status).toBe(403);
    expect(operatorRpcMock).not.toHaveBeenCalled();
    expect(canManageMock).not.toHaveBeenCalled();
    expect(loadPoliciesMock).not.toHaveBeenCalled();
  });

  it("returns the read model and dedicated permission status", async () => {
    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(loadPoliciesMock).toHaveBeenCalledExactlyOnceWith(
      "read_eve_model_policy_catalog",
      { p_tenant_id: administrator.tenantId, p_limit: 31 },
    );
    expect(operatorRpcMock).toHaveBeenCalledExactlyOnceWith(
      "platform_operator_session",
    );
    expect(canManageMock).toHaveBeenCalledWith(
      expect.objectContaining({ platformOperator: true }),
    );
    const requestId: unknown = expect.any(String);

    await expect(response.json()).resolves.toEqual({
      canManage: true,
      policies: [],
      budgetOverrides: [],
      requestId,
    });
  });

  it("names where older versions start when the catalog has more than one page (ISM-49)", async () => {
    const rows = Array.from({ length: 31 }, (_, index) =>
      policyRow(33 - index),
    );

    loadPoliciesMock.mockResolvedValue({
      data: { policies: rows, budget_overrides: [] },
      error: null,
    });

    const response = await GET(request());

    const body = z
      .object({
        nextBeforeVersion: z.number(),
        policies: z.array(z.object({ version: z.number() })),
      })
      .parse(await response.json());

    expect(body.policies.map(({ version }) => version)).toEqual(
      rows.slice(0, 30).map(({ version }) => version),
    );
    expect(body.nextBeforeVersion).toBe(4);
  });

  it("reads one page of older versions by keyset, operator-checked (ISM-49)", async () => {
    loadPoliciesMock.mockResolvedValue({
      data: [3, 2, 1].map(policyRow),
      error: null,
    });

    const response = await GET(request("GET", undefined, "?beforeVersion=4"));

    expect(response.status).toBe(200);
    expect(operatorRpcMock).toHaveBeenCalledOnce();
    expect(loadPoliciesMock).toHaveBeenCalledExactlyOnceWith(
      "read_eve_model_policy_versions",
      { p_tenant_id: administrator.tenantId, p_before_version: 4, p_limit: 31 },
    );

    const body = z
      .strictObject({
        policies: z.array(z.object({ version: z.number() })),
        requestId: z.string(),
      })
      .parse(await response.json());

    expect(body.policies.map(({ version }) => version)).toEqual([3, 2, 1]);
  });

  it.each([
    { name: "names the next page", returned: 31, nextBeforeVersion: 20 },
    { name: "ends", returned: 30, nextBeforeVersion: undefined },
  ])(
    "$name when $returned older versions come back (ISM-49)",
    async ({ returned, nextBeforeVersion }) => {
      loadPoliciesMock.mockResolvedValue({
        data: Array.from({ length: returned }, (_, index) =>
          policyRow(49 - index),
        ),
        error: null,
      });

      const response = await GET(
        request("GET", undefined, "?beforeVersion=50"),
      );

      const body = z
        .strictObject({
          nextBeforeVersion: z.number().optional(),
          policies: z.array(z.object({ version: z.number() })),
          requestId: z.string(),
        })
        .parse(await response.json());

      expect(body.policies.map(({ version }) => version)).toEqual(
        Array.from({ length: 30 }, (_, index) => 49 - index),
      );
      expect(body.nextBeforeVersion).toBe(nextBeforeVersion);
    },
  );

  it.each(["", "0", "-1", "x", "1.5", "1e2", "9999999999"])(
    "refuses the older-versions cursor %j with 400 (ISM-49)",
    async (cursor) => {
      const response = await GET(
        request("GET", undefined, `?beforeVersion=${cursor}`),
      );

      expect(response.status).toBe(400);
      expect(loadPoliciesMock).not.toHaveBeenCalled();
    },
  );

  it("creates a valid platform policy draft", async () => {
    const { createDefaultEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/schema");

    createDraftMock.mockResolvedValue("00000000-0000-4000-8000-000000000004");

    const response = await POST(
      request("POST", { policy: createDefaultEveModelPolicy() }),
    );

    expect(response.status).toBe(201);

    const draftAuthor: unknown = expect.objectContaining({
      profileId: administrator.profileId,
    });

    const platformPolicy: unknown = expect.objectContaining({
      scope: "platform",
    });

    expect(createDraftMock).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: draftAuthor,
        policy: platformPolicy,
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
      data: { operator_id: administrator.userId },
      error: null,
    });

    const { createDefaultEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/schema");

    createDraftMock.mockResolvedValue("00000000-0000-4000-8000-000000000004");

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
