import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";

import { loadEveApprovalBudgetAdminView } from "../../../../packages/api/src/eve/approval-budget/store";

function budgetClient(rows: Record<string, readonly object[]> = {}) {
  const queries = new Map<string, URLSearchParams>();

  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.replace("/rest/v1/", "");
    queries.set(table, searchParams);

    return Response.json(rows[table] ?? []);
  });

  return { client, queries };
}

describe("Eve approval and budget store", () => {
  it("loads active-runs catalog entries", async () => {
    const catalogResult = {
      data: [
        {
          action_id: "engineering.monitor.collect",
          trust_zone: "engineering",
          write_class: "operational",
          governance_domain: "active_runs",
          budget_scope_type: "expensive_feature",
          budget_scope_id: "engineering-health-monitors",
          request_cost: 1,
          usd_micros_cost: 500,
          input_token_cost: 0,
          output_token_cost: 0,
        },
      ],
      error: null,
    };

    const { client: supabaseAdmin, queries } = budgetClient({
      eve_action_policy_catalog: catalogResult.data,
    });

    const view = await loadEveApprovalBudgetAdminView({
      supabaseAdmin,
      tenantId: "11111111-1111-4111-8111-111111111111",
    });

    expect(
      [...queries.keys()].sort((left, right) => left.localeCompare(right)),
    ).toEqual([
      "eve_action_approvals",
      "eve_action_policy_catalog",
      "eve_approval_policies",
      "eve_budget_emergency_overrides",
      "eve_budget_usage_windows",
      "eve_operational_budgets",
      "eve_policy_decisions",
    ]);

    for (const query of queries.values()) {
      expect(query.has("select")).toBe(true);
    }

    expect(queries.get("eve_action_policy_catalog")?.get("is_active")).toBe(
      "eq.true",
    );

    for (const table of [
      "eve_action_policy_catalog",
      "eve_approval_policies",
      "eve_operational_budgets",
      "eve_budget_usage_windows",
      "eve_action_approvals",
      "eve_policy_decisions",
    ]) {
      expect(queries.get(table)?.has("order")).toBe(true);
    }

    for (const table of ["eve_action_approvals", "eve_policy_decisions"]) {
      expect(queries.get(table)?.get("limit")).toBe("50");
      expect(queries.get(table)?.get("tenant_id")).toBe(
        "eq.11111111-1111-4111-8111-111111111111",
      );
    }

    expect(
      queries.get("eve_budget_emergency_overrides")?.get("expires_at"),
    ).toMatch(/^gt\./);
    expect(view.catalog).toEqual([
      expect.objectContaining({
        actionId: "engineering.monitor.collect",
        domain: "active_runs",
      }),
    ]);
  });

  it("loads tenant-owned budget usage and overrides only", async () => {
    const { client, queries } = budgetClient();
    await loadEveApprovalBudgetAdminView({
      supabaseAdmin: client,
      tenantId: "00000000-0000-4000-8000-000000000001",
    });

    for (const table of [
      "eve_budget_usage_windows",
      "eve_budget_emergency_overrides",
    ]) {
      expect(queries.get(table)?.get("tenant_id")).toBe(
        "eq.00000000-0000-4000-8000-000000000001",
      );
    }
  });

  it("names each active emergency override on its budget, so a read can show a grant that was asked for (R1)", async () => {
    const budgetId = "22222222-2222-4222-8222-222222222222";

    const rows = {
      eve_operational_budgets: [
        {
          id: budgetId,
          scope_type: "expensive_feature",
          scope_id: "policy-tracer",
          max_requests: 10,
          max_usd_micros: 0,
          max_input_tokens: 0,
          max_output_tokens: 0,
          window_seconds: 3600,
        },
      ],
      eve_budget_emergency_overrides: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          budget_id: budgetId,
          additional_requests: 1,
          additional_usd_micros: 0,
          additional_input_tokens: 0,
          additional_output_tokens: 0,
        },
        {
          id: "44444444-4444-4444-8444-444444444444",
          budget_id: budgetId,
          additional_requests: 2,
          additional_usd_micros: 0,
          additional_input_tokens: 0,
          additional_output_tokens: 0,
        },
      ],
    };

    const { client } = budgetClient(rows);

    const view = await loadEveApprovalBudgetAdminView({
      supabaseAdmin: client,
      tenantId: "00000000-0000-4000-8000-000000000001",
    });

    expect(view.budgets).toEqual([
      expect.objectContaining({
        id: budgetId,
        additionalRequests: 3,
        overrideIds: [
          "33333333-3333-4333-8333-333333333333",
          "44444444-4444-4444-8444-444444444444",
        ],
      }),
    ]);
  });

  it("preserves an explicitly unclassified policy decision", async () => {
    const decisionResult = {
      data: [
        {
          action_id: "unknown.action",
          created_at: "2026-08-02T00:00:00.000Z",
          decision: "deny",
          id: "00000000-0000-4000-8000-000000000003",
          reason: "unknown_action",
          target_key: "workflow:unknown",
          trust_zone: "unclassified",
          write_class: "unclassified",
        },
      ],
      error: null,
    };

    const { client } = budgetClient({
      eve_policy_decisions: decisionResult.data,
    });

    const view = await loadEveApprovalBudgetAdminView({
      supabaseAdmin: client,
      tenantId: "00000000-0000-4000-8000-000000000001",
    });

    expect(view.decisions).toEqual([
      expect.objectContaining({
        actionId: "unknown.action",
        reason: "unknown_action",
        trustZone: "unclassified",
        writeClass: "unclassified",
      }),
    ]);
  });
});
