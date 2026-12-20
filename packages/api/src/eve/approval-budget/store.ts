import { z } from "zod";

import {
  EVE_APPROVAL_MODES,
  EVE_BUDGET_SCOPE_TYPES,
  EVE_POLICY_ACTION_IDS,
  EVE_RECORDED_TRUST_ZONES,
  EVE_RECORDED_WRITE_CLASSES,
  EVE_TRUST_ZONES,
  EVE_WRITE_CLASSES,
} from "./types";
import { commandClient } from "../../posts/command-client";
import { readAllPages } from "../../shared/read-all-pages";

import type {
  EveActionApprovalRecord,
  EveActionCatalogEntry,
  EveApprovalBudgetAdminView,
  EveApprovalPolicyRecord,
  EveBudgetRecord,
  EvePolicyDecisionRecord,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const catalogSchema = z.object({
  action_id: z.enum(EVE_POLICY_ACTION_IDS),
  trust_zone: z.enum(EVE_TRUST_ZONES),
  write_class: z.enum(EVE_WRITE_CLASSES),
  governance_domain: z.enum([
    "active_runs",
    "production_writes",
    "dynamic_workflows",
  ]),
  budget_scope_type: z.enum(EVE_BUDGET_SCOPE_TYPES),
  budget_scope_id: z.string(),
  request_cost: z.number().int().nonnegative(),
  usd_micros_cost: z.number().int().nonnegative(),
  input_token_cost: z.number().int().nonnegative(),
  output_token_cost: z.number().int().nonnegative(),
});

const policySchema = z.object({
  trust_zone: z.enum(EVE_TRUST_ZONES),
  operational_mode: z.enum(EVE_APPROVAL_MODES),
  updated_at: z.string(),
});

const budgetSchema = z.object({
  id: z.uuid(),
  scope_type: z.enum(EVE_BUDGET_SCOPE_TYPES),
  scope_id: z.string(),
  max_requests: z.number().int().nonnegative(),
  max_usd_micros: z.number().int().nonnegative(),
  max_input_tokens: z.number().int().nonnegative(),
  max_output_tokens: z.number().int().nonnegative(),
  window_seconds: z.number().int().positive(),
});

const usageSchema = z.object({
  budget_id: z.uuid(),
  window_started_at: z.string(),
  used_requests: z.number().int().nonnegative(),
  used_usd_micros: z.number().int().nonnegative(),
  used_input_tokens: z.number().int().nonnegative(),
  used_output_tokens: z.number().int().nonnegative(),
});

const overrideSchema = z.object({
  id: z.uuid(),
  budget_id: z.uuid(),
  additional_requests: z.number().int().nonnegative(),
  additional_usd_micros: z.number().int().nonnegative(),
  additional_input_tokens: z.number().int().nonnegative(),
  additional_output_tokens: z.number().int().nonnegative(),
});

const approvalSchema = z.object({
  id: z.uuid(),
  action_id: z.string(),
  target_key: z.string(),
  trust_zone: z.enum(EVE_TRUST_ZONES),
  approval_level: z.enum(["zone", "strict"]),
  status: z.enum(["pending", "approved", "denied", "used"]),
  expires_at: z.string(),
  created_at: z.string(),
});

const decisionSchema = z.object({
  id: z.uuid(),
  action_id: z.string(),
  target_key: z.string(),
  trust_zone: z.enum(EVE_RECORDED_TRUST_ZONES),
  write_class: z.enum(EVE_RECORDED_WRITE_CLASSES),
  decision: z.enum(["allow", "deny", "pause", "override"]),
  reason: z.string(),
  created_at: z.string(),
});

type CatalogRow = z.output<typeof catalogSchema>;

type PolicyRow = z.output<typeof policySchema>;

type ApprovalRow = z.output<typeof approvalSchema>;

type DecisionRow = z.output<typeof decisionSchema>;

function mapCatalog(row: CatalogRow): EveActionCatalogEntry {
  return {
    actionId: row.action_id,
    trustZone: row.trust_zone,
    writeClass: row.write_class,
    domain: row.governance_domain,
    budgetScopeType: row.budget_scope_type,
    budgetScopeId: row.budget_scope_id,
    requestCost: row.request_cost,
    usdMicrosCost: row.usd_micros_cost,
    inputTokenCost: row.input_token_cost,
    outputTokenCost: row.output_token_cost,
  };
}

function mapPolicy(row: PolicyRow): EveApprovalPolicyRecord {
  return {
    trustZone: row.trust_zone,
    operationalMode: row.operational_mode,
    updatedAt: row.updated_at,
  };
}

function mapApproval(row: ApprovalRow): EveActionApprovalRecord {
  return {
    id: row.id,
    actionId: row.action_id,
    targetKey: row.target_key,
    trustZone: row.trust_zone,
    approvalLevel: row.approval_level,
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function mapDecision(row: DecisionRow): EvePolicyDecisionRecord {
  return {
    id: row.id,
    actionId: row.action_id,
    targetKey: row.target_key,
    trustZone: row.trust_zone,
    writeClass: row.write_class,
    decision: row.decision,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

const sessionApprovalPolicyCatalogSchema = z.object({
  action_catalog: z.array(z.unknown()),
  approval_policies: z.array(z.unknown()),
  operational_budgets: z.array(z.unknown()),
});

export async function loadEveApprovalBudgetAdminView(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<EveApprovalBudgetAdminView> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve approval budget store client is unavailable.");
  }

  let catalogData: unknown[];
  let policyData: unknown[];
  let budgetData: unknown[];

  const approvalQuery = () =>
    client
      .from("eve_action_approvals")
      .select(
        "id, action_id, target_key, trust_zone, approval_level, status, expires_at, created_at",
      )
      .eq("tenant_id", input.tenantId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });

  const [usageResult, overrideResult, approvalResult, decisionResult] =
    await Promise.all([
      client
        .from("eve_budget_usage_windows")
        .select(
          "budget_id, window_started_at, used_requests, used_usd_micros, used_input_tokens, used_output_tokens",
        )
        .eq("tenant_id", input.tenantId)
        .order("window_started_at", { ascending: false }),
      client
        .from("eve_budget_emergency_overrides")
        .select(
          "id, budget_id, additional_requests, additional_usd_micros, additional_input_tokens, additional_output_tokens",
        )
        .eq("tenant_id", input.tenantId)
        .gt("expires_at", new Date().toISOString()),
      approvalQuery().limit(50),
      client
        .from("eve_policy_decisions")
        .select(
          "id, action_id, target_key, trust_zone, write_class, decision, reason, created_at",
        )
        .eq("tenant_id", input.tenantId)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

  if (input.sessionClient) {
    const { data, error } = await commandClient(input.sessionClient).rpc(
      "read_eve_approval_policy_catalog_for_session",
      { p_tenant_id: input.tenantId },
    );

    if (error) {
      throw new Error(error.message);
    }

    const parsedCatalog = sessionApprovalPolicyCatalogSchema.parse(data);
    catalogData = parsedCatalog.action_catalog;
    policyData = parsedCatalog.approval_policies;
    budgetData = parsedCatalog.operational_budgets;
  } else {
    const admin = input.supabaseAdmin;

    if (!admin) {
      throw new Error("Eve approval budget store client is unavailable.");
    }

    const [catalogResult, policyResult, budgetResult] = await Promise.all([
      admin
        .from("eve_action_policy_catalog")
        .select(
          "action_id, trust_zone, write_class, governance_domain, budget_scope_type, budget_scope_id, request_cost, usd_micros_cost, input_token_cost, output_token_cost",
        )
        .eq("is_active", true)
        .order("action_id"),
      admin
        .from("eve_approval_policies")
        .select("trust_zone, operational_mode, updated_at")
        .order("trust_zone"),
      admin
        .from("eve_operational_budgets")
        .select(
          "id, scope_type, scope_id, max_requests, max_usd_micros, max_input_tokens, max_output_tokens, window_seconds",
        )
        .order("scope_type"),
    ]);

    for (const result of [catalogResult, policyResult, budgetResult]) {
      if (result.error) {
        throw new Error(result.error.message);
      }
    }

    catalogData = catalogResult.data ?? [];
    policyData = policyResult.data ?? [];
    budgetData = budgetResult.data ?? [];
  }

  for (const result of [
    usageResult,
    overrideResult,
    approvalResult,
    decisionResult,
  ]) {
    if (result.error) {
      throw new Error(result.error.message);
    }
  }

  const recent = approvalResult.data ?? [];
  const oldest = recent.at(-1);
  const approvals = new Map(recent.map((row) => [row.id, row]));

  if (oldest) {
    const now = new Date().toISOString();

    const older = await readAllPages((from, to) =>
      approvalQuery()
        .lte("created_at", oldest.created_at)
        .in("status", ["pending", "approved"])
        .gt("expires_at", now)
        .range(from, to),
    );

    for (const row of older) {
      approvals.set(row.id, row);
    }
  }

  const catalogResult = { data: catalogData };
  const policyResult = { data: policyData };
  const budgetResult = { data: budgetData };
  const latestUsage = new Map<string, z.infer<typeof usageSchema>>();

  for (const value of usageResult.data ?? []) {
    const row = usageSchema.parse(value);

    if (!latestUsage.has(row.budget_id)) {
      latestUsage.set(row.budget_id, row);
    }
  }

  const additions = new Map<
    string,
    {
      ids: string[];
      requests: number;
      usd: number;
      input: number;
      output: number;
    }
  >();

  for (const value of overrideResult.data ?? []) {
    const row = overrideSchema.parse(value);

    const current = additions.get(row.budget_id) ?? {
      ids: [],
      requests: 0,
      usd: 0,
      input: 0,
      output: 0,
    };

    current.ids.push(row.id);
    current.requests += row.additional_requests;
    current.usd += row.additional_usd_micros;
    current.input += row.additional_input_tokens;
    current.output += row.additional_output_tokens;
    additions.set(row.budget_id, current);
  }

  const budgets: EveBudgetRecord[] = (budgetResult.data ?? []).map((value) => {
    const row = budgetSchema.parse(value);
    const candidateUsage = latestUsage.get(row.id);

    const windowEndsAt = candidateUsage
      ? new Date(
          new Date(candidateUsage.window_started_at).getTime() +
            row.window_seconds * 1000,
        )
      : undefined;

    const usage =
      windowEndsAt && windowEndsAt.getTime() > Date.now()
        ? candidateUsage
        : undefined;

    const extra = additions.get(row.id) ?? {
      ids: [],
      requests: 0,
      usd: 0,
      input: 0,
      output: 0,
    };

    return {
      id: row.id,
      scopeType: row.scope_type,
      scopeId: row.scope_id,
      maxRequests: row.max_requests,
      maxUsdMicros: row.max_usd_micros,
      maxInputTokens: row.max_input_tokens,
      maxOutputTokens: row.max_output_tokens,
      windowSeconds: row.window_seconds,
      usedRequests: usage?.used_requests ?? 0,
      usedUsdMicros: usage?.used_usd_micros ?? 0,
      usedInputTokens: usage?.used_input_tokens ?? 0,
      usedOutputTokens: usage?.used_output_tokens ?? 0,
      additionalRequests: extra.requests,
      additionalUsdMicros: extra.usd,
      additionalInputTokens: extra.input,
      additionalOutputTokens: extra.output,
      overrideIds: extra.ids,
      windowEndsAt: usage ? windowEndsAt?.toISOString() : undefined,
    };
  });

  return {
    catalog: (catalogResult.data ?? []).map((row) =>
      mapCatalog(catalogSchema.parse(row)),
    ),
    policies: (policyResult.data ?? []).map((row) =>
      mapPolicy(policySchema.parse(row)),
    ),
    budgets,
    approvals: Array.from(approvals.values(), (row) =>
      mapApproval(approvalSchema.parse(row)),
    ),
    decisions: (decisionResult.data ?? []).map((row) =>
      mapDecision(decisionSchema.parse(row)),
    ),
  };
}
