import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { EveRpcReply } from "./eve-rpc-client";

import { createDefaultEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/schema";

import type { AuthenticatedContext } from "@asym/auth/context";

const auth = {
  userId: "user_1",
  email: "admin@example.com",
  tenantId: "00000000-0000-4000-8000-000000000003",
  role: "admin",
  memberships: [],
  profileId: "00000000-0000-4000-8000-000000000002",
  isAuthenticated: true,
} satisfies AuthenticatedContext;

const auditId: unknown = expect.any(String);

const sessionScope = {
  p_tenant_id: auth.tenantId,
  p_audit_id: auditId,
};

const requests = vi.fn<typeof fetch>();
const denials: unknown[] = [];

function policyClient(
  rpcName: string,
  reply: EveRpcReply,
  options: { grant?: boolean; hash?: string } = {},
) {
  let sent = false;
  requests.mockImplementation(async (input, init) => {
    const request = new Request(input, init);

    if (new URL(request.url).origin !== FAKE_SUPABASE_URL) {
      throw new Error("Unexpected database destination");
    }

    const { pathname, searchParams } = new URL(request.url);

    if (
      request.method === "GET" &&
      pathname === "/rest/v1/eve_ai_settings_grants" &&
      searchParams.get("tenant_id") === `eq.${auth.tenantId}` &&
      searchParams.get("profile_id") === `eq.${auth.profileId}` &&
      searchParams.get("permission") === "eq.ai.settings.manage" &&
      searchParams.get("is_active") === "eq.true"
    ) {
      return Response.json(options.grant ? [{ id: "grant" }] : []);
    }

    if (
      request.method === "POST" &&
      pathname === "/rest/v1/rpc/read_eve_model_policy_by_id" &&
      options.hash
    ) {
      return Response.json({
        id: "00000000-0000-4000-8000-000000000004",
        version: 1,
        status: "draft",
        previous_policy_id: null,
        eval_status: "not_evaluated",
        eval_summary: null,
        evaluated_at: null,
        activated_at: null,
        created_by_profile_id: auth.profileId,
        created_at: "2026-07-19T00:00:00.000Z",
        policy: createDefaultEveModelPolicy(),
        policy_hash: options.hash,
      });
    }

    if (
      request.method === "POST" &&
      pathname === "/rest/v1/rpc/append_eve_audit_event_for_session"
    ) {
      denials.push(await request.json());

      return Response.json(true);
    }

    if (
      !sent &&
      request.method === "POST" &&
      pathname === `/rest/v1/rpc/${rpcName}`
    ) {
      sent = true;

      return Response.json(reply.error ?? reply.data, {
        status: reply.error === null ? 200 : 400,
      });
    }

    throw new Error(`Unexpected policy operation ${pathname}`);
  });
  const client = createFakeSupabaseClient(requests);

  return { client, rpc: vi.spyOn(client, "rpc") };
}

describe("Eve model-policy control", () => {
  afterEach(() => {
    denials.length = 0;

    for (const result of requests.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected policy operation", { cause: result.value });
      }
    }
  });

  it("refuses every model-policy mutation when called without an authenticated session", async () => {
    const control =
      await import("../../../../packages/api/src/eve/model-policy/control");

    const policyId = "00000000-0000-4000-8000-000000000004";

    const expected = {
      status: 401,
      message:
        "An authenticated session is required to change Eve model policy.",
    };

    await expect(
      control.createEveModelPolicyDraft({
        auth,
        policy: createDefaultEveModelPolicy(),
      }),
    ).rejects.toMatchObject(expected);
    await expect(
      control.evaluateEveModelPolicyDraft({ auth, policyId }),
    ).rejects.toMatchObject(expected);
    await expect(
      control.activateEveModelPolicy({
        auth,
        expectedActivePolicyId: null,
        policyId,
      }),
    ).rejects.toMatchObject(expected);
    await expect(
      control.rollbackEveModelPolicy({
        auth,
        expectedActivePolicyId: policyId,
      }),
    ).rejects.toMatchObject(expected);
    await expect(
      control.createEveModelBudgetOverride({
        auth,
        overrideId: "00000000-0000-4000-8000-000000000010",
        policyId,
        scopeType: "role",
        scopeId: "agent",
        expiresAt: "2026-11-21T00:00:00Z",
        reason: "incident",
        additionalRequests: 1,
        additionalInputTokens: 1,
        additionalOutputTokens: 1,
        additionalUsdMicros: 1,
      }),
    ).rejects.toMatchObject(expected);
  });

  it("creates an immutable hashed draft through the platform operator session RPC", async () => {
    const policyId = "00000000-0000-4000-8000-000000000004";

    const { client: sessionClient, rpc } = policyClient(
      "platform_create_eve_model_policy_draft",
      {
        data: policyId,
        error: null,
      },
    );

    const { createEveModelPolicyDraft } =
      await import("../../../../packages/api/src/eve/model-policy/control");

    await expect(
      createEveModelPolicyDraft({
        auth,
        platformOperator: true,
        policy: createDefaultEveModelPolicy(),
        sessionClient,
      }),
    ).resolves.toBe(policyId);

    await expect(
      createEveModelPolicyDraft({
        auth,
        platformOperator: false,
        policy: createDefaultEveModelPolicy(),
        sessionClient,
      }),
    ).rejects.toMatchObject({ status: 403 });

    const deniedDraftEvent: unknown = expect.objectContaining({
      action: "model_policy.permission_denied",
      evidenceSummary: JSON.stringify({
        attemptedAction: "draft",
        requiredPermission: "ai.settings.manage",
      }),
    });

    expect(denials).toEqual([
      expect.objectContaining({
        p_tenant_id: auth.tenantId,
        p_event: deniedDraftEvent,
      }),
    ]);
    const policyHash: unknown = expect.stringMatching(/^[a-f0-9]{64}$/);
    expect(rpc).toHaveBeenCalledWith(
      "platform_create_eve_model_policy_draft",
      expect.objectContaining({
        ...sessionScope,
        p_policy_hash: policyHash,
      }),
    );
  });

  it("runs the server evaluator against the stored immutable hash", async () => {
    const policy = createDefaultEveModelPolicy();

    const { hashEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/evaluator");

    const policyHash = await hashEveModelPolicy(policy);

    const { client: sessionClient, rpc } = policyClient(
      "platform_evaluate_eve_model_policy_draft",
      { data: true, error: null },
      { hash: policyHash },
    );

    const { evaluateEveModelPolicyDraft } =
      await import("../../../../packages/api/src/eve/model-policy/control");

    await expect(
      evaluateEveModelPolicyDraft({
        auth,
        platformOperator: true,
        policyId: "00000000-0000-4000-8000-000000000004",
        sessionClient,
      }),
    ).resolves.toBeUndefined();

    const evaluation: unknown = expect.objectContaining({ status: "passed" });
    expect(rpc).toHaveBeenCalledWith(
      "platform_evaluate_eve_model_policy_draft",
      expect.objectContaining({
        p_policy_hash: policyHash,
        ...sessionScope,
        p_eval_status: "passed",
        p_eval_summary: evaluation,
      }),
    );
  });

  it.each([
    ["activate", "platform_activate_eve_model_policy"],
    ["rollback", "platform_rollback_eve_model_policy"],
    ["override_budget", "platform_apply_eve_model_budget_override"],
  ] as const)(
    "routes verified operator changes on %s through the operator session RPC",
    async (action, rpcName) => {
      const policyId = "00000000-0000-4000-8000-000000000004";

      const { client: sessionClient, rpc } = policyClient(rpcName, {
        data: action === "override_budget" ? policyId : true,
        error: null,
      });

      const input = {
        auth,
        platformOperator: true,
        policyId,
        expectedActivePolicyId: policyId,
        sessionClient,
      };

      const control =
        await import("../../../../packages/api/src/eve/model-policy/control");

      async function change(platformOperator: boolean) {
        const options = { ...input, platformOperator };

        if (action === "activate") {
          await control.activateEveModelPolicy(options);

          return;
        }

        if (action === "rollback") {
          await control.rollbackEveModelPolicy(options);

          return;
        }

        await control.createEveModelBudgetOverride({
          ...options,
          overrideId: "00000000-0000-4000-8000-000000000010",
          scopeType: "role",
          scopeId: "agent",
          expiresAt: "2026-11-21T00:00:00Z",
          reason: "incident",
          additionalRequests: 1,
          additionalInputTokens: 1,
          additionalOutputTokens: 1,
          additionalUsdMicros: 1,
        });
      }

      await change(true);
      await expect(change(false)).rejects.toMatchObject({ status: 403 });

      const deniedEvent: unknown = expect.objectContaining({
        action: "model_policy.permission_denied",
        evidenceSummary: JSON.stringify({
          attemptedAction: action,
          requiredPermission: "ai.settings.manage",
        }),
      });

      expect(denials).toEqual([
        expect.objectContaining({
          p_tenant_id: auth.tenantId,
          p_event: deniedEvent,
        }),
      ]);
      expect(rpc).toHaveBeenCalledWith(
        rpcName,
        expect.objectContaining(sessionScope),
      );
    },
  );

  describe("an emergency allowance is applied once per identity (R1)", () => {
    const overrideId = "00000000-0000-4000-8000-000000000010";

    const allowance = {
      auth,
      overrideId,
      policyId: "00000000-0000-4000-8000-000000000004",
      scopeType: "role" as const,
      scopeId: "agent",
      expiresAt: "2026-12-06T13:00:00.000Z",
      reason: "incident",
      additionalRequests: 10,
      additionalInputTokens: 0,
      additionalOutputTokens: 0,
      additionalUsdMicros: 1_000_000,
    };

    it("sends the press's identity to the function that applies it once, and answers that identity", async () => {
      const { client: sessionClient, rpc } = policyClient(
        "apply_eve_model_budget_override_for_session",
        {
          data: overrideId,
          error: null,
        },
        { grant: true },
      );

      const { createEveModelBudgetOverride } =
        await import("../../../../packages/api/src/eve/model-policy/control");

      await expect(
        createEveModelBudgetOverride({
          ...allowance,
          sessionClient,
        }),
      ).resolves.toBe(overrideId);
      expect(rpc).toHaveBeenCalledExactlyOnceWith(
        "apply_eve_model_budget_override_for_session",
        expect.objectContaining({
          p_override_id: overrideId,
          p_policy_id: allowance.policyId,
          p_scope_type: "role",
          p_scope_id: "agent",
          p_additional_requests: 10,
          p_additional_usd_micros: 1_000_000,
          p_expires_at: allowance.expiresAt,
          p_tenant_id: auth.tenantId,
        }),
      );
    });

    it("refuses with a conflict when the identity was already used for other contents, by another person or in another organization", async () => {
      const { client: sessionClient } = policyClient(
        "apply_eve_model_budget_override_for_session",
        {
          data: null,
          error: { message: "eve_model_budget_override_identity_reused" },
        },
        { grant: true },
      );

      const { createEveModelBudgetOverride } =
        await import("../../../../packages/api/src/eve/model-policy/control");

      await expect(
        createEveModelBudgetOverride({
          ...allowance,
          sessionClient,
        }),
      ).rejects.toMatchObject({
        status: 409,
        message:
          "This allowance was already asked for with other contents. Nothing new was applied: start a new allowance instead.",
      });
    });
  });

  it("fails closed when activation has not passed evaluation", async () => {
    const { client: sessionClient } = policyClient(
      "activate_eve_model_policy_for_session",
      {
        data: null,
        error: { message: "eve_model_policy_eval_required" },
      },
      { grant: true },
    );

    const { activateEveModelPolicy } =
      await import("../../../../packages/api/src/eve/model-policy/control");

    await expect(
      activateEveModelPolicy({
        auth,
        policyId: "00000000-0000-4000-8000-000000000004",
        expectedActivePolicyId: null,
        sessionClient,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: "The policy must pass its current eval gate before activation.",
    });
  });
});
