import { describe, expect, it, vi } from "vitest";

import { loadEveApprovalBudgetAdminView } from "../../../../packages/api/src/eve/approval-budget/store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const emptyResult = { data: [], error: null };

function createQuery(
  resultValue: { data: unknown[]; error: null } = emptyResult,
) {
  const result = Promise.resolve(resultValue);

  const query = Object.assign(result, {
    eq: vi.fn(),
    gt: vi.fn(),
    limit: vi.fn(),
    order: vi.fn(),
    select: vi.fn(),
  });

  query.eq.mockReturnValue(query);
  query.gt.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  query.order.mockReturnValue(query);
  query.select.mockReturnValue(query);

  return query;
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

    const supabaseAdmin = {
      from: vi.fn((table: string) => {
        if (table === "eve_action_policy_catalog") {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue(catalogResult),
              }),
            }),
          };
        }

        if (
          table === "eve_approval_policies" ||
          table === "eve_operational_budgets"
        ) {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue(emptyResult),
            }),
          };
        }

        if (table === "eve_budget_usage_windows") {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue(emptyResult),
              }),
            }),
          };
        }

        if (table === "eve_budget_emergency_overrides") {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                gt: vi.fn().mockResolvedValue(emptyResult),
              }),
            }),
          };
        }

        if (
          table === "eve_action_approvals" ||
          table === "eve_policy_decisions"
        ) {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                order: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValue(emptyResult),
                }),
              }),
            }),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }),
    } as unknown as AdminSupabaseClient;

    const view = await loadEveApprovalBudgetAdminView({
      supabaseAdmin,
      tenantId: "11111111-1111-4111-8111-111111111111",
    });

    expect(view.catalog).toEqual([
      expect.objectContaining({
        actionId: "engineering.monitor.collect",
        domain: "active_runs",
      }),
    ]);
  });

  it("loads tenant-owned budget usage and overrides only", async () => {
    const queries = new Map<string, ReturnType<typeof createQuery>>();

    const client = {
      from: vi.fn((table: string) => {
        const query = createQuery();
        queries.set(table, query);

        return query;
      }),
    } as unknown as AdminSupabaseClient;

    await loadEveApprovalBudgetAdminView({
      supabaseAdmin: client,
      tenantId: "00000000-0000-4000-8000-000000000001",
    });

    expect(queries.get("eve_budget_usage_windows")?.eq).toHaveBeenCalledWith(
      "tenant_id",
      "00000000-0000-4000-8000-000000000001",
    );
    expect(
      queries.get("eve_budget_emergency_overrides")?.eq,
    ).toHaveBeenCalledWith("tenant_id", "00000000-0000-4000-8000-000000000001");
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

    const byTable = new Map(Object.entries(rows));

    const client = {
      from: vi.fn((table: string) =>
        createQuery({ data: byTable.get(table) ?? [], error: null }),
      ),
    } as unknown as AdminSupabaseClient;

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

    const client = {
      from: vi.fn((table: string) =>
        createQuery(
          table === "eve_policy_decisions" ? decisionResult : emptyResult,
        ),
      ),
    } as unknown as AdminSupabaseClient;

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
