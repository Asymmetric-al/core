import { describe, expect, it, vi } from "vitest";

import { eveRpcClient } from "./eve-rpc-client";

import { jsonObjectSchema } from "../../../../packages/database/types/json";
import type { JsonObject } from "../../../../packages/database/types/json";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { AuthenticatedContext } from "@asym/auth/context";

import { createServiceEveSessionIdentity } from "../../../../packages/api/src/eve/session-ownership/identity";

const auth = {
  userId: "user_1",
  email: "admin@example.com",
  tenantId: "00000000-0000-4000-8000-000000000001",
  profileId: "00000000-0000-4000-8000-000000000002",
  role: "super_admin",
  memberships: [],
  isAuthenticated: true,
} satisfies AuthenticatedContext;

const OVERRIDE_ID = "00000000-0000-4000-8000-000000000010";

describe("an emergency override is applied once per identity (R1)", () => {
  const override = {
    auth,
    overrideId: OVERRIDE_ID,
    scopeType: "expensive_feature" as const,
    scopeId: "policy-tracer",
    additionalRequests: 1,
    additionalUsdMicros: 0,
    additionalInputTokens: 0,
    additionalOutputTokens: 0,
    expiresAt: "2026-12-06T13:00:00.000Z",
    reason: "One-hour emergency allowance.",
  };

  it("sends the press's identity to the organization's own command on the caller's session, naming neither the organization nor the actor, and answers that identity", async () => {
    const { client: sessionClient, rpc } = eveRpcClient({
      data: { overrideId: OVERRIDE_ID },
      error: null,
    });

    const { createEveBudgetEmergencyOverride } =
      await import("../../../../packages/api/src/eve/approval-budget/control");

    await expect(
      createEveBudgetEmergencyOverride({
        ...override,
        sessionClient,
      }),
    ).resolves.toBe(OVERRIDE_ID);
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "apply_eve_budget_emergency_override",
      {
        p_override_id: OVERRIDE_ID,
        p_scope_type: "expensive_feature",
        p_scope_id: "policy-tracer",
        p_additional_requests: 1,
        p_additional_usd_micros: 0,
        p_additional_input_tokens: 0,
        p_additional_output_tokens: 0,
        p_expires_at: override.expiresAt,
        p_reason: override.reason,
      },
    );
  });

  it("refuses with a conflict when the identity was already used for other contents, by another person or in another organization", async () => {
    const { client: sessionClient } = eveRpcClient({
      data: null,
      error: { code: "23505", message: "eve_budget_override_identity_reused" },
    });

    const { createEveBudgetEmergencyOverride } =
      await import("../../../../packages/api/src/eve/approval-budget/control");

    await expect(
      createEveBudgetEmergencyOverride({
        ...override,
        sessionClient,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message:
        "This allowance was already asked for with other contents. Nothing new was applied: start a new allowance instead.",
    });
  });
});

function policyClient(result: {
  actionId: string;
  trustZone: string;
  writeClass: string;
  decision: string;
  reason: string;
}) {
  const calls: [string, JsonObject][] = [];

  const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    if (!pathname.startsWith("/rest/v1/rpc/")) {
      throw new Error(`Unexpected policy read ${pathname}`);
    }

    calls.push([
      pathname.slice("/rest/v1/rpc/".length),
      await parsePostgrestJsonBody(init, jsonObjectSchema),
    ]);

    return Response.json(result);
  });

  return { supabaseAdmin, calls };
}

function approvalClient(approvalId: string | null) {
  const filters: [string, string][] = [];

  const supabaseAdmin = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname === "/rest/v1/rpc/decide_eve_policy_approval") {
      return Response.json(null);
    }

    if (pathname !== "/rest/v1/eve_action_approvals") {
      throw new Error(`Unexpected approval read ${pathname}`);
    }

    for (const [key, value] of searchParams) {
      if (value.startsWith("eq.")) {
        filters.push([key, value.slice(3)]);
      }
    }

    return Response.json(approvalId === null ? [] : [{ id: approvalId }]);
  });

  const rpc = vi.spyOn(supabaseAdmin, "rpc");

  return { supabaseAdmin, filters, rpc };
}

describe("Eve approval and budget controls", () => {
  it("consults runtime policy with only verified session identity fields", async () => {
    const result = {
      actionId: "engineering.dynamic_workflow.execute",
      trustZone: "engineering",
      writeClass: "operational",
      decision: "allow",
      reason: "operational_policy_allowed",
    };

    const { supabaseAdmin, calls } = policyClient(result);

    const identity = createServiceEveSessionIdentity({
      serviceId: "github-app:123",
      initiatorId: "installation:123",
      initiatorType: "system",
      tenantId: auth.tenantId,
    });

    const { executeEveRuntimePolicyConsult } =
      await import("../../../../packages/api/src/eve/approval-budget/control");

    await expect(
      executeEveRuntimePolicyConsult({
        actionId: "engineering.dynamic_workflow.execute",
        identity,
        sessionId: "root-session",
        supabaseAdmin,
        targetKey: "workflow:review-417",
      }),
    ).resolves.toEqual(result);
    expect(calls).toContainEqual([
      "consult_eve_runtime_budget_policy",
      expect.objectContaining({
        p_action_id: "engineering.dynamic_workflow.execute",
        p_actor_id: "github-app:123",
        p_session_id: "root-session",
        p_tenant_id: auth.tenantId,
      }),
    ]);
    const params = calls[0]?.[1];
    expect(params).not.toHaveProperty("p_identity_mode");
    expect(params).not.toHaveProperty("p_governance_domain");
    expect(params).not.toHaveProperty("p_request_cost");
  });

  it("submits only a fixed action id and target, never caller-selected policy fields", async () => {
    const result = {
      actionId: "engineering.review_artifact.write",
      trustZone: "engineering",
      writeClass: "operational",
      decision: "allow",
      reason: "operational_policy_allowed",
    };

    const { supabaseAdmin, calls } = policyClient(result);

    const { executeEvePolicyTracer } =
      await import("../../../../packages/api/src/eve/approval-budget/control");

    await expect(
      executeEvePolicyTracer({
        actionId: "engineering.review_artifact.write",
        targetKey: "review:one",
        auth,
        supabaseAdmin,
      }),
    ).resolves.toEqual(result);
    expect(calls).toContainEqual([
      "consult_eve_approval_budget_policy",
      expect.objectContaining({
        p_action_id: "engineering.review_artifact.write",
        p_target_key: "review:one",
        p_actor_profile_id: auth.profileId,
        p_tenant_id: auth.tenantId,
      }),
    ]);
    const params = calls[0]?.[1];
    expect(params).not.toHaveProperty("p_trust_zone");
    expect(params).not.toHaveProperty("p_write_class");
    expect(params).not.toHaveProperty("p_request_cost");
  });

  it("fails a permissioned mutation closed when its dedicated grant is absent", async () => {
    const { client: sessionClient } = eveRpcClient({
      data: null,
      error: {
        code: "42501",
        message: "eve_budget_override_permission_required",
      },
    });

    const { createEveBudgetEmergencyOverride } =
      await import("../../../../packages/api/src/eve/approval-budget/control");

    await expect(
      createEveBudgetEmergencyOverride({
        overrideId: OVERRIDE_ID,
        scopeType: "expensive_feature",
        scopeId: "policy-tracer",
        additionalRequests: 1,
        additionalUsdMicros: 0,
        additionalInputTokens: 0,
        additionalOutputTokens: 0,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        reason: "Critical tracer proof",
        sessionClient,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("checks approval-response tenant and user ownership before the decision RPC", async () => {
    const { supabaseAdmin, filters, rpc } = approvalClient(
      "00000000-0000-4000-8000-000000000003",
    );

    const { decideEvePolicyApproval } =
      await import("../../../../packages/api/src/eve/approval-budget/control");

    await decideEvePolicyApproval({
      approvalId: "00000000-0000-4000-8000-000000000003",
      approved: true,
      auth,
      reason: "Explicitly approved after review.",
      supabaseAdmin,
    });

    expect(filters).toHaveLength(3);
    expect(filters[0]).toEqual(["id", "00000000-0000-4000-8000-000000000003"]);
    expect(filters[1]).toEqual(["tenant_id", auth.tenantId]);
    expect(filters[2]).toEqual(["requested_by_profile_id", auth.profileId]);
    expect(rpc).toHaveBeenCalledWith(
      "decide_eve_policy_approval",
      expect.objectContaining({
        p_actor_profile_id: auth.profileId,
        p_tenant_id: auth.tenantId,
      }),
    );
  });

  it("refuses an approval response not owned by the verified admin", async () => {
    const { supabaseAdmin, rpc } = approvalClient(null);

    const { decideEvePolicyApproval } =
      await import("../../../../packages/api/src/eve/approval-budget/control");

    await expect(
      decideEvePolicyApproval({
        approvalId: "00000000-0000-4000-8000-000000000004",
        approved: false,
        auth,
        reason: "Not authorized for this request.",
        supabaseAdmin,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(rpc).not.toHaveBeenCalled();
  });
});
