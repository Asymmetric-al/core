import { evaluateEveModelPolicy, hashEveModelPolicy } from "./evaluator";
import { assertEveModelPolicyPermission } from "./permissions";
import { loadEveModelPolicyById } from "./store";
import { commandClient } from "../../posts/command-client";
import { ApiHttpError } from "../../shared/api-http-error";
import { summarizeEveAuditValue } from "../audit/redaction";
import { isString } from "../value-guards";

import type { EveModelPolicyDocument } from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";
import { rpcArgs, toJsonObject } from "@asym/database/types";

function requireSessionClient(
  sessionClient: RequestSessionClient | undefined,
): RequestSessionClient {
  if (!sessionClient) {
    throw new ApiHttpError(
      401,
      "An authenticated session is required to change Eve model policy.",
    );
  }

  return sessionClient;
}

function mapMutationError(
  error: { message?: string; code?: string } | null,
): never {
  const message = error?.message ?? "eve_model_policy_mutation_failed";

  if (error?.code === "42501") {
    throw new ApiHttpError(403, "Forbidden: requires ai.settings.manage");
  }

  if (message.includes("eve_model_policy_eval_required")) {
    throw new ApiHttpError(
      409,
      "The policy must pass its current eval gate before activation.",
    );
  }

  if (message.includes("stale_eve_active_model_policy")) {
    throw new ApiHttpError(
      409,
      "The active model policy changed. Refresh and retry deliberately.",
    );
  }

  if (message.includes("stale_eve_model_policy_evaluation")) {
    throw new ApiHttpError(
      409,
      "The model policy changed after evaluation began. Refresh and retry.",
    );
  }

  if (message.includes("missing_eve_model_policy_rollback_target")) {
    throw new ApiHttpError(
      409,
      "There is no prior evaluated policy to restore.",
    );
  }

  if (message.includes("missing_eve_model_policy")) {
    throw new ApiHttpError(404, "Eve model policy was not found.");
  }

  if (message.includes("eve_model_budget_override_identity_reused")) {
    throw new ApiHttpError(
      409,
      "This allowance was already asked for with other contents. Nothing new was applied: start a new allowance instead.",
    );
  }

  if (message.includes("eve_model_budget_override_limit_exceeded")) {
    throw new ApiHttpError(
      400,
      "Emergency overrides are limited to 24 hours and the documented hard ceilings.",
    );
  }

  if (message.includes("invalid_eve_model_")) {
    throw new ApiHttpError(400, "The Eve model-policy mutation is invalid.");
  }

  throw new Error(message);
}

function throwGovernanceBlocked(): never {
  throw new ApiHttpError(
    409,
    "Model-policy changes are blocked by Eve governance state.",
  );
}

function readUuidMutationResult(
  data: string | null | undefined,
  error: { message?: string; code?: string } | null,
): string {
  if (error) {
    mapMutationError(error);
  }

  if (data === null) {
    throwGovernanceBlocked();
  }

  if (!isString(data)) {
    mapMutationError(null);
  }

  return data;
}

function assertBooleanMutationResult(
  data: boolean | null | undefined,
  error: { message?: string; code?: string } | null,
): void {
  if (error) {
    mapMutationError(error);
  }

  if (data === false) {
    throwGovernanceBlocked();
  }

  if (data !== true) {
    mapMutationError(null);
  }
}

export async function createEveModelPolicyDraft(input: {
  auth: AuthenticatedContext;
  platformOperator?: boolean;
  policy: EveModelPolicyDocument;
  sessionClient?: RequestSessionClient;
}): Promise<string> {
  const sessionClient = requireSessionClient(input.sessionClient);

  await assertEveModelPolicyPermission({
    action: "draft",
    auth: input.auth,
    platformOperator: input.platformOperator,
    sessionClient,
    target: "model_policy:platform",
  });
  const policyHash = await hashEveModelPolicy(input.policy);
  const auditId = crypto.randomUUID();

  const rpcName = input.platformOperator
    ? "platform_create_eve_model_policy_draft"
    : "create_eve_model_policy_draft_for_session";

  const { data, error } = await commandClient(sessionClient).rpc(rpcName, {
    p_tenant_id: input.auth.tenantId,
    p_policy: toJsonObject(input.policy),
    p_policy_hash: policyHash,
    p_audit_id: auditId,
  });

  return readUuidMutationResult(data, error);
}

export async function evaluateEveModelPolicyDraft(input: {
  auth: AuthenticatedContext;
  platformOperator?: boolean;
  policyId: string;
  sessionClient?: RequestSessionClient;
}): Promise<void> {
  const sessionClient = requireSessionClient(input.sessionClient);

  await assertEveModelPolicyPermission({
    action: "evaluate",
    auth: input.auth,
    platformOperator: input.platformOperator,
    sessionClient,
    target: `model_policy:${input.policyId}`,
  });

  const policy = await loadEveModelPolicyById({
    policyId: input.policyId,
    sessionClient,
    tenantId: input.auth.tenantId,
  });

  if (!policy) {
    throw new ApiHttpError(404, "Eve model policy was not found.");
  }

  const currentHash = await hashEveModelPolicy(policy.policy);

  if (currentHash !== policy.policyHash) {
    throw new ApiHttpError(
      409,
      "The stored policy no longer matches its immutable hash.",
    );
  }

  const evaluation = evaluateEveModelPolicy(policy.policy);

  const rpcName = input.platformOperator
    ? "platform_evaluate_eve_model_policy_draft"
    : "evaluate_eve_model_policy_draft_for_session";

  const { data, error } = await commandClient(sessionClient).rpc(rpcName, {
    p_tenant_id: input.auth.tenantId,
    p_policy_id: input.policyId,
    p_policy_hash: currentHash,
    p_eval_status: evaluation.status,
    p_eval_summary: toJsonObject(evaluation),
    p_audit_id: crypto.randomUUID(),
  });

  assertBooleanMutationResult(data, error);
}

export async function activateEveModelPolicy(input: {
  auth: AuthenticatedContext;
  platformOperator?: boolean;
  expectedActivePolicyId: string | null;
  policyId: string;
  sessionClient?: RequestSessionClient;
}): Promise<void> {
  const sessionClient = requireSessionClient(input.sessionClient);

  await assertEveModelPolicyPermission({
    action: "activate",
    auth: input.auth,
    platformOperator: input.platformOperator,
    sessionClient,
    target: `model_policy:${input.policyId}`,
  });

  const activateArgs = {
    p_tenant_id: input.auth.tenantId,
    p_policy_id: input.policyId,
    p_expected_active_policy_id: input.expectedActivePolicyId,
    p_audit_id: crypto.randomUUID(),
  };

  const { data, error } = input.platformOperator
    ? await commandClient(sessionClient).rpc(
        "platform_activate_eve_model_policy",
        rpcArgs("platform_activate_eve_model_policy", activateArgs),
      )
    : await commandClient(sessionClient).rpc(
        "activate_eve_model_policy_for_session",
        rpcArgs("activate_eve_model_policy_for_session", activateArgs),
      );

  assertBooleanMutationResult(data, error);
}

export async function rollbackEveModelPolicy(input: {
  auth: AuthenticatedContext;
  platformOperator?: boolean;
  expectedActivePolicyId: string;
  sessionClient?: RequestSessionClient;
}): Promise<void> {
  const sessionClient = requireSessionClient(input.sessionClient);

  await assertEveModelPolicyPermission({
    action: "rollback",
    auth: input.auth,
    platformOperator: input.platformOperator,
    sessionClient,
    target: `model_policy:${input.expectedActivePolicyId}`,
  });

  const rpcName = input.platformOperator
    ? "platform_rollback_eve_model_policy"
    : "rollback_eve_model_policy_for_session";

  const { data, error } = await commandClient(sessionClient).rpc(rpcName, {
    p_tenant_id: input.auth.tenantId,
    p_expected_active_policy_id: input.expectedActivePolicyId,
    p_audit_id: crypto.randomUUID(),
  });

  assertBooleanMutationResult(data, error);
}

export async function createEveModelBudgetOverride(input: {
  additionalInputTokens: number;
  additionalOutputTokens: number;
  additionalRequests: number;
  additionalUsdMicros: number;
  auth: AuthenticatedContext;
  platformOperator?: boolean;
  expiresAt: string;
  overrideId: string;
  policyId: string;
  reason: string;
  scopeId: string;
  scopeType: "role" | "subagent";
  sessionClient?: RequestSessionClient;
}): Promise<string> {
  const sessionClient = requireSessionClient(input.sessionClient);

  await assertEveModelPolicyPermission({
    action: "override_budget",
    auth: input.auth,
    platformOperator: input.platformOperator,
    sessionClient,
    target: `${input.scopeType}:${input.scopeId}`,
  });

  const rpcName = input.platformOperator
    ? "platform_apply_eve_model_budget_override"
    : "apply_eve_model_budget_override_for_session";

  const { data, error } = await commandClient(sessionClient).rpc(rpcName, {
    p_tenant_id: input.auth.tenantId,
    p_override_id: input.overrideId,
    p_policy_id: input.policyId,
    p_scope_type: input.scopeType,
    p_scope_id: input.scopeId,
    p_additional_usd_micros: input.additionalUsdMicros,
    p_additional_input_tokens: input.additionalInputTokens,
    p_additional_output_tokens: input.additionalOutputTokens,
    p_additional_requests: input.additionalRequests,
    p_expires_at: input.expiresAt,
    p_reason: summarizeEveAuditValue(input.reason),
    p_audit_id: crypto.randomUUID(),
  });

  return readUuidMutationResult(data, error);
}
