import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { eveApprovalBudgetAnswerSchema } from "../../../../packages/api/src/eve/approval-budget/answer";
import { loadEveApprovalBudgetAdminView } from "../../../../packages/api/src/eve/approval-budget/store";

const tenantId = "11111111-1111-4111-8111-111111111111";
const otherTenantId = "22222222-2222-4222-8222-222222222222";
const now = Date.parse("2026-12-20T12:00:00Z");

function approval(id: number, status: string, secondsToExpiry = id) {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    tenant_id: tenantId,
    action_id: "engineering.review_artifact.write",
    target_key: "review:tracer",
    trust_zone: "engineering",
    approval_level: "zone",
    status,
    created_at: new Date(
      now + secondsToExpiry * 1000 - 86_400_000,
    ).toISOString(),
    expires_at: new Date(now + secondsToExpiry * 1000).toISOString(),
  };
}

async function readApprovals(rows: ReturnType<typeof approval>[]) {
  vi.useFakeTimers({ now, toFake: ["Date"] });

  const sessionClient = Object.assign(
    createFakeSupabaseClient(async () =>
      Response.json({
        action_catalog: [],
        approval_policies: [],
        operational_budgets: [],
      }),
    ),
    strictTableClient(
      {
        eve_action_approvals: rows,
        eve_budget_usage_windows: [],
        eve_budget_emergency_overrides: [],
        eve_policy_decisions: [],
      },
      { cap: 50 },
    ),
  );

  const view = await loadEveApprovalBudgetAdminView({
    sessionClient,
    tenantId,
  });

  return eveApprovalBudgetAnswerSchema.parse({
    ...view,
    requestId: "request-1",
  }).approvals;
}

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
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps older live requests for the queue and tracer beyond the latest 50 approvals", async () => {
    const pending = approval(4, "pending");
    const approved = approval(5, "approved");

    const history = Array.from({ length: 50 }, (_, index) =>
      approval(100 - index, index % 2 === 0 ? "denied" : "used"),
    );

    const approvals = await readApprovals([
      approval(1, "pending", 0),
      approval(2, "approved", -1),
      approval(3, "denied"),
      pending,
      approved,
      approval(6, "used"),
      ...history,
      { ...approval(101, "pending"), tenant_id: otherTenantId },
      { ...approval(7, "approved"), tenant_id: otherTenantId },
    ]);

    expect(approvals.map(({ id }) => id)).toEqual([
      ...history.map(({ id }) => id),
      approved.id,
      pending.id,
    ]);
  });

  it("pages live requests sharing a timestamp and target exactly once per ID, descending ID on ties", async () => {
    const requests = Array.from({ length: 103 }, (_, index) =>
      approval(index + 1, index % 2 === 0 ? "pending" : "approved", 60),
    );

    const approvals = await readApprovals([
      ...requests,
      { ...approval(104, "pending", 60), tenant_id: otherTenantId },
    ]);

    expect(approvals.map(({ id }) => id)).toEqual(
      requests.toReversed().map(({ id }) => id),
    );
  });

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
