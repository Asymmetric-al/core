import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";

import { createDefaultEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/schema";
import {
  hasEveAiSettingsGrant,
  loadEveModelPolicies,
} from "../../../../packages/api/src/eve/model-policy/store";

describe("Eve model-policy store", () => {
  it("maps versioned database rows into the admin policy model", async () => {
    const rows = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        version: 2,
        status: "active",
        previous_policy_id: "00000000-0000-4000-8000-000000000002",
        policy: createDefaultEveModelPolicy(),
        policy_hash: "a".repeat(64),
        eval_status: "passed",
        eval_summary: {
          status: "passed",
          evaluatedAt: "2026-07-17T12:00:00.000Z",
          checks: [{ id: "safe", passed: true, message: "Safe." }],
        },
        evaluated_at: "2026-07-17T12:00:00.000Z",
        activated_at: "2026-07-17T12:01:00.000Z",
        created_by_profile_id: "00000000-0000-4000-8000-000000000003",
        created_at: "2026-07-17T11:00:00.000Z",
      },
    ];

    const queries: URLSearchParams[] = [];

    const client = createFakeSupabaseClient(async (input) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      expect(pathname).toBe("/rest/v1/eve_model_policies");
      queries.push(searchParams);

      return Response.json(rows);
    });

    const policies = await loadEveModelPolicies({
      supabaseAdmin: client,
      limit: 10,
    });

    expect(queries.map((params) => params.get("order"))).toEqual([
      "version.desc",
    ]);
    expect(queries.map((params) => params.get("limit"))).toEqual(["10"]);
    expect(policies).toEqual([
      expect.objectContaining({
        version: 2,
        status: "active",
        evalStatus: "passed",
        previousPolicyId: "00000000-0000-4000-8000-000000000002",
        policyHash: "a".repeat(64),
      }),
    ]);
  });

  it("requires the exact active tenant/profile AI-settings grant", async () => {
    const filters: [string, string][] = [];

    const client = createFakeSupabaseClient(async (input) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      expect(pathname).toBe("/rest/v1/eve_ai_settings_grants");
      filters.push(
        ...[...searchParams].filter(([column]) => column !== "select"),
      );

      return Response.json([{ id: "00000000-0000-4000-8000-000000000004" }]);
    });

    await expect(
      hasEveAiSettingsGrant({
        supabaseAdmin: client,
        tenantId: "00000000-0000-4000-8000-000000000005",
        profileId: "00000000-0000-4000-8000-000000000006",
      }),
    ).resolves.toBe(true);

    expect(filters).toEqual([
      ["tenant_id", "eq.00000000-0000-4000-8000-000000000005"],
      ["profile_id", "eq.00000000-0000-4000-8000-000000000006"],
      ["permission", "eq.ai.settings.manage"],
      ["is_active", "eq.true"],
    ]);
  });
});
