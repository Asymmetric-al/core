import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { hashEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/evaluator";

import { createDefaultEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/schema";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const POLICY_ID = "00000000-0000-4000-8000-000000000004";
const OVERRIDE_ID = "00000000-0000-4000-8000-000000000005";
const policy = createDefaultEveModelPolicy();

const auth = {
  userId: "user_1",
  email: "admin@example.com",
  tenantId: "00000000-0000-4000-8000-000000000003",
  role: "super_admin",
  memberships: [],
  profileId: "00000000-0000-4000-8000-000000000002",
  isAuthenticated: true,
} satisfies AuthenticatedContext;

type ControlModule =
  typeof import("../../../../packages/api/src/eve/model-policy/control");

type MutationCase = {
  blockedResult: null | false;
  invoke: (
    supabaseAdmin: AdminSupabaseClient,
  ) => Promise<void> | Promise<string>;
  name: string;
  rpcName: string;
  successResult: string | true;
  unexpectedResult: unknown;
};

let control: ControlModule;

function mutationCases(): MutationCase[] {
  return [
    {
      name: "draft creation",
      rpcName: "create_eve_model_policy_draft",
      blockedResult: null,
      successResult: POLICY_ID,
      unexpectedResult: true,
      invoke: (supabaseAdmin) =>
        control.createEveModelPolicyDraft({ auth, policy, supabaseAdmin }),
    },
    {
      name: "evaluation",
      rpcName: "evaluate_eve_model_policy_draft",
      blockedResult: false,
      successResult: true,
      unexpectedResult: null,
      invoke: (supabaseAdmin) =>
        control.evaluateEveModelPolicyDraft({
          auth,
          policyId: POLICY_ID,
          supabaseAdmin,
        }),
    },
    {
      name: "activation",
      rpcName: "activate_eve_model_policy",
      blockedResult: false,
      successResult: true,
      unexpectedResult: null,
      invoke: (supabaseAdmin) =>
        control.activateEveModelPolicy({
          auth,
          expectedActivePolicyId: null,
          policyId: POLICY_ID,
          supabaseAdmin,
        }),
    },
    {
      name: "rollback",
      rpcName: "rollback_eve_model_policy",
      blockedResult: false,
      successResult: true,
      unexpectedResult: null,
      invoke: (supabaseAdmin) =>
        control.rollbackEveModelPolicy({
          auth,
          expectedActivePolicyId: POLICY_ID,
          supabaseAdmin,
        }),
    },
    {
      name: "budget override",
      rpcName: "apply_eve_model_budget_override",
      blockedResult: null,
      successResult: OVERRIDE_ID,
      unexpectedResult: true,
      invoke: (supabaseAdmin) =>
        control.createEveModelBudgetOverride({
          additionalInputTokens: 1,
          additionalOutputTokens: 1,
          additionalRequests: 1,
          additionalUsdMicros: 1,
          auth,
          expiresAt: "2026-07-20T00:00:00.000Z",
          overrideId: OVERRIDE_ID,
          policyId: POLICY_ID,
          reason: "Incident response",
          scopeId: "agent",
          scopeType: "role",
          supabaseAdmin,
        }),
    },
  ];
}

const requests = vi.fn<typeof fetch>();

function adminClientWithResult(
  data: unknown,
  error: { message: string } | null,
  rpcName: string,
) {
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
      return Response.json([{ id: "grant" }]);
    }

    if (
      request.method === "GET" &&
      rpcName === "evaluate_eve_model_policy_draft" &&
      pathname === "/rest/v1/eve_model_policies" &&
      searchParams.get("id") === `eq.${POLICY_ID}`
    ) {
      return Response.json([
        {
          id: POLICY_ID,
          status: "draft",
          version: 1,
          previous_policy_id: null,
          eval_status: "not_evaluated",
          eval_summary: null,
          evaluated_at: null,
          activated_at: null,
          created_at: "2026-07-19T00:00:00.000Z",
          created_by_profile_id: auth.profileId,
          policy,
          policy_hash: await hashEveModelPolicy(policy),
        },
      ]);
    }

    if (request.method === "POST" && pathname === `/rest/v1/rpc/${rpcName}`) {
      return error === null
        ? Response.json(data)
        : Response.json(error, { status: 400 });
    }

    throw new Error(`Unexpected policy request ${request.method} ${pathname}`);
  });
  const supabaseAdmin = createFakeSupabaseClient(requests);
  const rpc = vi.spyOn(supabaseAdmin, "rpc");

  return { rpc, supabaseAdmin };
}

describe("Eve model-policy blocked mutation sentinels", () => {
  beforeAll(async () => {
    control =
      await import("../../../../packages/api/src/eve/model-policy/control");
  });

  afterEach(() => {
    for (const result of requests.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  });

  it.each(mutationCases())(
    "maps the committed $name blocked sentinel to the governance conflict",
    async ({ blockedResult, invoke, rpcName }) => {
      const { rpc, supabaseAdmin } = adminClientWithResult(
        blockedResult,
        null,
        rpcName,
      );

      await expect(invoke(supabaseAdmin)).rejects.toMatchObject({
        status: 409,
        message: "Model-policy changes are blocked by Eve governance state.",
      });
      expect(rpc).toHaveBeenCalledWith(rpcName, expect.any(Object));
    },
  );

  it.each(mutationCases())(
    "accepts only the declared $name success result",
    async ({ invoke, successResult, rpcName }) => {
      const { supabaseAdmin, rpc } = adminClientWithResult(
        successResult,
        null,
        rpcName,
      );

      await invoke(supabaseAdmin);
      expect(rpc).toHaveBeenCalledWith(rpcName, expect.any(Object));
    },
  );

  it.each(mutationCases())(
    "fails closed for an unexpected successful $name result shape",
    async ({ invoke, unexpectedResult, rpcName }) => {
      const { supabaseAdmin } = adminClientWithResult(
        unexpectedResult,
        null,
        rpcName,
      );

      await expect(invoke(supabaseAdmin)).rejects.toThrow(
        "eve_model_policy_mutation_failed",
      );
    },
  );

  it("does not treat exception text as a committed governance rejection", async () => {
    const { supabaseAdmin } = adminClientWithResult(
      null,
      {
        message: "eve_model_policy_changes_blocked",
      },
      "activate_eve_model_policy",
    );

    const activation = mutationCases().find(
      ({ rpcName }) => rpcName === "activate_eve_model_policy",
    );

    if (!activation) {
      throw new Error("missing activation mutation test case");
    }

    const rejection = await activation
      .invoke(supabaseAdmin)
      .catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(Error);
    expect(rejection).toMatchObject({
      message: "eve_model_policy_changes_blocked",
    });
    expect(rejection).not.toMatchObject({ status: 409 });
  });
});
