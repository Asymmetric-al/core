import { z } from "zod";

import { staffRefusalError } from "../../identity/staff-refusal";
import { commandClient } from "../../posts/command-client";
import type { CommandRefusal } from "../../posts/command-client";
import { ApiHttpError } from "../../shared/api-http-error";
import { createAdminEveAuditIdentity } from "../audit";
import type { EveVerifiedAuditIdentity } from "../audit";

import { EVE_RECORDED_TRUST_ZONES, EVE_RECORDED_WRITE_CLASSES } from "./types";
import type {
  EveBudgetScopeType,
  EvePolicyActionId,
  EvePolicyConsultResult,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { EveSessionIdentity } from "../session-ownership/types";
import { isFalsyJson, isString } from "../value-guards";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";

function verifiedIdentityParams(identity: EveVerifiedAuditIdentity) {
  if (!identity.actorProfileId || !identity.tenantId) {
    throw new Error(
      "Eve policy consultation requires a tenant-linked actor profile.",
    );
  }

  return {
    p_actor_id: identity.actorId,
    p_actor_profile_id: identity.actorProfileId,
    p_actor_role: identity.actorRole ?? null,
    p_tenant_id: identity.tenantId,
    p_initiator_type: identity.initiatorType,
    p_initiator_id: identity.initiatorId,
  };
}

function identityParams(auth: AuthenticatedContext) {
  return verifiedIdentityParams(
    createAdminEveAuditIdentity(auth, { tenantId: auth.tenantId }),
  );
}

const ALLOWANCE_IDENTITY_REUSED =
  "This allowance was already asked for with other contents. Nothing new was applied: start a new allowance instead.";

function mapError(error: { message?: string } | null): never {
  const message = error?.message ?? "eve_approval_budget_mutation_failed";

  if (message.includes("permission_required")) {
    throw new ApiHttpError(
      403,
      "A dedicated Eve policy permission is required.",
    );
  }

  if (message.includes("missing_eve_action_approval")) {
    throw new ApiHttpError(404, "Approval request was not found.");
  }

  if (message.includes("stale_eve_action_approval")) {
    throw new ApiHttpError(409, "Approval is no longer pending.");
  }

  if (message.includes("missing_eve_operational_budget")) {
    throw new ApiHttpError(404, "Budget was not found.");
  }

  if (message.includes("invalid_eve_")) {
    throw new ApiHttpError(400, "The approval or budget request is invalid.");
  }

  if (message.includes("actor_tenant_mismatch")) {
    throw new ApiHttpError(403, "Actor ownership could not be verified.");
  }

  if (message.includes("runtime_session_identity_mismatch")) {
    throw new ApiHttpError(
      403,
      "Runtime session ownership could not be verified.",
    );
  }

  throw new Error(message);
}

const evePolicyConsultResultSchema = z.object({
  actionId: z.string(),
  artifactId: z.string().optional(),
  consumedApprovalId: z.uuid().optional(),
  decision: z.enum(["allow", "deny", "pause"]),
  reason: z.enum([
    "approval_required",
    "budget_exhausted",
    "budget_not_configured",
    "governance_blocked",
    "operational_policy_allowed",
    "policy_denied",
    "unknown_action",
  ]),
  retryAfterSeconds: z.number().int().positive().optional(),
  trustZone: z.enum(EVE_RECORDED_TRUST_ZONES),
  writeClass: z.enum(EVE_RECORDED_WRITE_CLASSES),
});

export async function executeEveRuntimePolicyConsult(input: {
  actionId: EvePolicyActionId;
  identity: EveSessionIdentity;
  sessionId: string;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  targetKey: string;
}): Promise<EvePolicyConsultResult> {
  if (input.sessionClient) {
    const { data, error } = await commandClient(input.sessionClient).rpc(
      "consult_eve_runtime_budget_for_session",
      {
        p_tenant_id: input.identity.tenantId,
        p_action_id: input.actionId,
        p_target_key: input.targetKey,
        p_decision_id: crypto.randomUUID(),
        p_audit_id: crypto.randomUUID(),
        p_session_id: input.sessionId,
      },
    );

    if (error || isFalsyJson(data)) {
      return mapError(error);
    }

    return evePolicyConsultResultSchema.parse(data);
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve approval budget store client is unavailable.");
  }

  const { data, error } = await input.supabaseAdmin.rpc(
    "consult_eve_runtime_budget_policy",
    {
      p_action_id: input.actionId,
      p_target_key: input.targetKey,
      p_decision_id: crypto.randomUUID(),
      p_audit_id: crypto.randomUUID(),
      p_session_id: input.sessionId,
      p_actor_id: input.identity.actorId,
      p_tenant_id: input.identity.tenantId,
    },
  );

  if (error || isFalsyJson(data)) {
    return mapError(error);
  }

  return evePolicyConsultResultSchema.parse(data);
}

export async function executeEvePolicyTracerAsIdentity(input: {
  actionId: EvePolicyActionId;
  approvalId?: string;
  identity: EveVerifiedAuditIdentity;
  supabaseAdmin: AdminSupabaseClient;
  targetKey: string;
}): Promise<EvePolicyConsultResult> {
  const { data, error } = await input.supabaseAdmin.rpc(
    "consult_eve_approval_budget_policy",
    rpcArgs("consult_eve_approval_budget_policy", {
      p_action_id: input.actionId,
      p_target_key: input.targetKey,
      p_approval_id: input.approvalId ?? null,
      p_decision_id: crypto.randomUUID(),
      p_audit_id: crypto.randomUUID(),
      ...verifiedIdentityParams(input.identity),
    }),
  );

  if (error || isFalsyJson(data)) {
    return mapError(error);
  }

  return evePolicyConsultResultSchema.parse(data);
}

export async function executeEvePolicyTracer(input: {
  actionId: EvePolicyActionId;
  approvalId?: string;
  auth: AuthenticatedContext;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  targetKey: string;
}): Promise<EvePolicyConsultResult> {
  if (input.sessionClient) {
    const { data, error } = await commandClient(input.sessionClient).rpc(
      "consult_eve_policy_for_session",
      rpcArgs("consult_eve_policy_for_session", {
        p_tenant_id: input.auth.tenantId,
        p_action_id: input.actionId,
        p_target_key: input.targetKey,
        p_approval_id: input.approvalId ?? null,
        p_decision_id: crypto.randomUUID(),
        p_audit_id: crypto.randomUUID(),
      }),
    );

    if (error || isFalsyJson(data)) {
      return mapError(error);
    }

    return evePolicyConsultResultSchema.parse(data);
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve approval budget store client is unavailable.");
  }

  return await executeEvePolicyTracerAsIdentity({
    actionId: input.actionId,
    approvalId: input.approvalId,
    identity: createAdminEveAuditIdentity(input.auth, {
      tenantId: input.auth.tenantId,
    }),
    supabaseAdmin: input.supabaseAdmin,
    targetKey: input.targetKey,
  });
}

export async function requestEvePolicyApproval(input: {
  actionId: EvePolicyActionId;
  auth: AuthenticatedContext;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
  targetKey: string;
}): Promise<string> {
  if (input.sessionClient) {
    const { data, error } = await commandClient(input.sessionClient).rpc(
      "request_eve_policy_approval_for_session",
      {
        p_tenant_id: input.auth.tenantId,
        p_action_id: input.actionId,
        p_target_key: input.targetKey,
        p_audit_id: crypto.randomUUID(),
      },
    );

    if (error || !isString(data)) {
      return mapError(error);
    }

    return data;
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve approval budget store client is unavailable.");
  }

  const { data, error } = await input.supabaseAdmin.rpc(
    "request_eve_policy_approval",
    rpcArgs("request_eve_policy_approval", {
      p_action_id: input.actionId,
      p_target_key: input.targetKey,
      p_audit_id: crypto.randomUUID(),
      ...identityParams(input.auth),
    }),
  );

  if (error || !isString(data)) {
    return mapError(error);
  }

  return data;
}

export async function decideEvePolicyApproval(input: {
  approvalId: string;
  approved: boolean;
  auth: AuthenticatedContext;
  reason: string;
  sessionClient?: RequestSessionClient;
  supabaseAdmin?: AdminSupabaseClient;
}): Promise<void> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve approval budget store client is unavailable.");
  }

  const { data: approval, error: ownershipError } = await client
    .from("eve_action_approvals")
    .select("id")
    .eq("id", input.approvalId)
    .eq("tenant_id", input.auth.tenantId)
    .eq("requested_by_profile_id", input.auth.profileId)
    .maybeSingle();

  if (ownershipError) {
    throw new Error(ownershipError.message);
  }

  if (!approval) {
    throw new ApiHttpError(
      403,
      "Approval response ownership could not be verified.",
    );
  }

  if (input.sessionClient) {
    const { error } = await commandClient(input.sessionClient).rpc(
      "decide_eve_policy_approval_for_session",
      {
        p_tenant_id: input.auth.tenantId,
        p_approval_id: input.approvalId,
        p_approved: input.approved,
        p_reason: input.reason,
        p_audit_id: crypto.randomUUID(),
      },
    );

    if (error) {
      mapError(error);
    }

    return;
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve approval budget store client is unavailable.");
  }

  const { error } = await input.supabaseAdmin.rpc(
    "decide_eve_policy_approval",
    rpcArgs("decide_eve_policy_approval", {
      p_approval_id: input.approvalId,
      p_approved: input.approved,
      p_reason: input.reason,
      p_audit_id: crypto.randomUUID(),
      ...identityParams(input.auth),
    }),
  );

  if (error) {
    mapError(error);
  }
}

function overrideRefusal(error: CommandRefusal | null): never {
  const staff = error ? staffRefusalError(error) : null;

  if (staff) {
    throw staff;
  }

  switch (error?.code ?? "") {
    case "23505": {
      throw new ApiHttpError(409, ALLOWANCE_IDENTITY_REUSED);
    }

    case "42501": {
      throw new ApiHttpError(
        403,
        "A dedicated Eve policy permission is required.",
      );
    }

    case "P0002": {
      throw new ApiHttpError(404, "Budget was not found.");
    }

    case "22023": {
      throw new ApiHttpError(400, "The approval or budget request is invalid.");
    }

    default: {
      throw new Error(error?.message ?? "eve_approval_budget_mutation_failed");
    }
  }
}

const overrideAnswerSchema = z.object({ overrideId: z.uuid() });

export async function createEveBudgetEmergencyOverride(input: {
  additionalInputTokens: number;
  additionalOutputTokens: number;
  additionalRequests: number;
  additionalUsdMicros: number;
  expiresAt: string;
  overrideId: string;
  reason: string;
  scopeId: string;
  scopeType: EveBudgetScopeType;
  sessionClient: RequestSessionClient;
}): Promise<string> {
  const { data, error } = await commandClient(input.sessionClient).rpc(
    "apply_eve_budget_emergency_override",
    {
      p_override_id: input.overrideId,
      p_scope_type: input.scopeType,
      p_scope_id: input.scopeId,
      p_additional_requests: input.additionalRequests,
      p_additional_usd_micros: input.additionalUsdMicros,
      p_additional_input_tokens: input.additionalInputTokens,
      p_additional_output_tokens: input.additionalOutputTokens,
      p_expires_at: input.expiresAt,
      p_reason: input.reason,
    },
  );

  if (error) {
    overrideRefusal(error);
  }

  return overrideAnswerSchema.parse(data).overrideId;
}
