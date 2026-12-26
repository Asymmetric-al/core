import { z } from "zod";

import { eveModelPolicyDocumentSchema } from "./schema";
import {
  EVE_MODEL_POLICY_EVAL_STATUSES,
  EVE_MODEL_POLICY_STATUSES,
} from "./types";
import { commandClient } from "../../posts/command-client";
import { isFalsyJson } from "../value-guards";

import type {
  EveModelBudgetOverride,
  EveModelPolicyRecord,
  EveModelPolicyVersionsPage,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const evaluationSchema = z.object({
  status: z.enum(["passed", "failed"]),
  evaluatedAt: z.string(),
  checks: z.array(
    z.object({
      id: z.string(),
      passed: z.boolean(),
      message: z.string(),
    }),
  ),
});

const policyRowSchema = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  status: z.enum(EVE_MODEL_POLICY_STATUSES),
  previous_policy_id: z.uuid().nullable(),
  policy: eveModelPolicyDocumentSchema,
  policy_hash: z.string().length(64),
  eval_status: z.enum(EVE_MODEL_POLICY_EVAL_STATUSES),
  eval_summary: evaluationSchema.nullable(),
  evaluated_at: z.string().nullable(),
  activated_at: z.string().nullable(),
  created_by_profile_id: z.uuid(),
  created_at: z.string(),
});

const budgetOverrideRowSchema = z.object({
  id: z.uuid(),
  policy_id: z.uuid(),
  scope_type: z.enum(["role", "subagent"]),
  scope_id: z.string(),
  additional_usd_micros: z.number().int().nonnegative(),
  additional_input_tokens: z.number().int().nonnegative(),
  additional_output_tokens: z.number().int().nonnegative(),
  additional_requests: z.number().int().nonnegative(),
  reason: z.string(),
  expires_at: z.string(),
  created_at: z.string(),
});

type PolicyRow = z.output<typeof policyRowSchema>;

type BudgetOverrideRow = z.output<typeof budgetOverrideRowSchema>;

function toPolicyRecord(parsed: PolicyRow): EveModelPolicyRecord {
  return {
    id: parsed.id,
    version: parsed.version,
    status: parsed.status,
    previousPolicyId: parsed.previous_policy_id ?? undefined,
    policy: parsed.policy,
    policyHash: parsed.policy_hash,
    evalStatus: parsed.eval_status,
    evalSummary: parsed.eval_summary ?? undefined,
    evaluatedAt: parsed.evaluated_at ?? undefined,
    activatedAt: parsed.activated_at ?? undefined,
    createdByProfileId: parsed.created_by_profile_id,
    createdAt: parsed.created_at,
  };
}

function toBudgetOverride(parsed: BudgetOverrideRow): EveModelBudgetOverride {
  return {
    id: parsed.id,
    policyId: parsed.policy_id,
    scopeType: parsed.scope_type,
    scopeId: parsed.scope_id,
    additionalUsdMicros: parsed.additional_usd_micros,
    additionalInputTokens: parsed.additional_input_tokens,
    additionalOutputTokens: parsed.additional_output_tokens,
    additionalRequests: parsed.additional_requests,
    reason: parsed.reason,
    expiresAt: parsed.expires_at,
    createdAt: parsed.created_at,
  };
}

const policySelect =
  "id, version, status, previous_policy_id, policy, policy_hash, eval_status, eval_summary, evaluated_at, activated_at, created_by_profile_id, created_at";

const modelPolicyCatalogSchema = z.object({
  active_policy: policyRowSchema.nullable().optional(),
  policies: z.array(policyRowSchema),
  budget_overrides: z.array(budgetOverrideRowSchema),
});

const EVE_MODEL_POLICY_PAGE_SIZE = 30;

function toVersionsPage(
  rows: PolicyRow[],
  limit: number,
): EveModelPolicyVersionsPage {
  const policies = rows.slice(0, limit).map(toPolicyRecord);
  const last = policies.at(-1);

  return rows.length > limit && last
    ? { policies, nextBeforeVersion: last.version }
    : { policies };
}

export async function loadEveModelPolicyCatalog(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  limit?: number;
}): Promise<
  EveModelPolicyVersionsPage & {
    activePolicy: EveModelPolicyRecord | null;
    budgetOverrides: EveModelBudgetOverride[];
  }
> {
  const limit = input.limit ?? EVE_MODEL_POLICY_PAGE_SIZE;

  const { data, error } = await commandClient(input.sessionClient).rpc(
    "read_eve_model_policy_catalog",
    { p_tenant_id: input.tenantId, p_limit: limit + 1 },
  );

  if (error) {
    throw new Error(error.message);
  }

  const parsed = modelPolicyCatalogSchema.parse(data);
  const page = toVersionsPage(parsed.policies, limit);
  const { policies } = page;
  let activePolicy: EveModelPolicyRecord | null = null;

  if (parsed.active_policy === undefined) {
    activePolicy =
      policies.find((policy) => policy.status === "active") ?? null;
  } else if (parsed.active_policy !== null) {
    activePolicy = toPolicyRecord(parsed.active_policy);
  }

  return {
    ...page,
    activePolicy,
    budgetOverrides: parsed.budget_overrides.map(toBudgetOverride),
  };
}

export async function loadEveModelPolicyVersions(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  beforeVersion: number;
}): Promise<EveModelPolicyVersionsPage> {
  const { data, error } = await commandClient(input.sessionClient).rpc(
    "read_eve_model_policy_versions",
    {
      p_tenant_id: input.tenantId,
      p_before_version: input.beforeVersion,
      p_limit: EVE_MODEL_POLICY_PAGE_SIZE + 1,
    },
  );

  if (error) {
    throw new Error(error.message);
  }

  return toVersionsPage(
    z.array(policyRowSchema).parse(data),
    EVE_MODEL_POLICY_PAGE_SIZE,
  );
}

export async function loadEveModelPolicies(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId?: string;
  limit?: number;
}): Promise<EveModelPolicyRecord[]> {
  if (input.sessionClient) {
    if (!input.tenantId) {
      throw new Error("Tenant scope is required to read Eve model policies.");
    }

    const catalog = await loadEveModelPolicyCatalog({
      sessionClient: input.sessionClient,
      tenantId: input.tenantId,
      limit: input.limit,
    });

    return catalog.policies;
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve model policy store client is unavailable.");
  }

  const { data, error } = await input.supabaseAdmin
    .from("eve_model_policies")
    .select(policySelect)
    .order("version", { ascending: false })
    .limit(input.limit ?? 30);

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map((row) => toPolicyRecord(policyRowSchema.parse(row)));
}

export async function loadEveModelPolicyById(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId?: string;
  policyId: string;
}): Promise<EveModelPolicyRecord | null> {
  if (input.sessionClient) {
    if (!input.tenantId) {
      throw new Error("Tenant scope is required to read Eve model policy.");
    }

    const { data, error } = await commandClient(input.sessionClient).rpc(
      "read_eve_model_policy_by_id",
      { p_tenant_id: input.tenantId, p_policy_id: input.policyId },
    );

    if (error) {
      throw new Error(error.message);
    }

    return isFalsyJson(data)
      ? null
      : toPolicyRecord(policyRowSchema.parse(data));
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve model policy store client is unavailable.");
  }

  const { data, error } = await input.supabaseAdmin
    .from("eve_model_policies")
    .select(policySelect)
    .eq("id", input.policyId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data ? toPolicyRecord(policyRowSchema.parse(data)) : null;
}

export async function loadActiveEveModelBudgetOverrides(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId?: string;
}): Promise<EveModelBudgetOverride[]> {
  if (input.sessionClient) {
    if (!input.tenantId) {
      throw new Error("Tenant scope is required to read budget overrides.");
    }

    const catalog = await loadEveModelPolicyCatalog({
      sessionClient: input.sessionClient,
      tenantId: input.tenantId,
      limit: 30,
    });

    return catalog.budgetOverrides;
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve model policy store client is unavailable.");
  }

  const { data, error } = await input.supabaseAdmin
    .from("eve_model_budget_overrides")
    .select(
      "id, policy_id, scope_type, scope_id, additional_usd_micros, additional_input_tokens, additional_output_tokens, additional_requests, reason, expires_at, created_at",
    )
    .gt("expires_at", new Date().toISOString())
    .order("expires_at", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map((row) =>
    toBudgetOverride(budgetOverrideRowSchema.parse(row)),
  );
}

export async function hasEveAiSettingsGrant(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  profileId: string;
  tenantId: string;
}): Promise<boolean> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve model policy store client is unavailable.");
  }

  const { data, error } = await client
    .from("eve_ai_settings_grants")
    .select("id")
    .eq("tenant_id", input.tenantId)
    .eq("profile_id", input.profileId)
    .eq("permission", "ai.settings.manage")
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data !== null;
}
