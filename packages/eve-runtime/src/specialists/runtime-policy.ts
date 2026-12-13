import { executeEveRuntimePolicyConsult } from "@asym/api/eve/approval-budget";
import { loadEveGovernanceSnapshot } from "@asym/api/eve/governance";
import {
  loadActiveEveModelBudgetOverrides,
  loadEveModelPolicies,
  loadEveModelPolicyCatalog,
  resolveEveModelRole,
} from "@asym/api/eve/model-policy";
import { EVE_SPECIALIST_CATALOG } from "@asym/api/eve/subagent-catalog";

import { prepareEveRuntimeActivation } from "../governance-boundary";
import { resolveEveRuntimeDbAccess } from "../session-client-registry";
import { claimEveSpecialistSession } from "./identity";

import type { EveRuntimeActivationPlan } from "../governance-boundary";
import type { EveModelUsageSnapshot } from "@asym/api/eve/model-policy/types";
import type { EveSessionAuthSnapshot } from "@asym/api/eve/session-ownership";
import type { EveSpecialistId } from "@asym/api/eve/subagent-catalog";

export async function resolveEveSpecialistActivation(input: {
  actionId?:
    | "engineering.dynamic_workflow.execute"
    | "engineering.subagent.delegate";
  auth: EveSessionAuthSnapshot | null;
  sessionId: string;
  specialistId: EveSpecialistId;
  usage: EveModelUsageSnapshot;
}): Promise<Extract<EveRuntimeActivationPlan, { enabled: true }> | null> {
  const access = await resolveEveRuntimeDbAccess({
    auth: input.auth,
    sessionId: input.sessionId,
  });

  if (!access) {
    return null;
  }

  const clientArgs =
    access.kind === "session"
      ? { sessionClient: access.sessionClient }
      : { supabaseAdmin: access.supabaseAdmin };

  await claimEveSpecialistSession({
    identity: access.identity,
    sessionId: input.sessionId,
    ...clientArgs,
  });

  const [governance, activePolicy, overrides] =
    access.kind === "session"
      ? await Promise.all([
          loadEveGovernanceSnapshot({
            sessionClient: access.sessionClient,
            tenantId: access.tenantId,
          }),
          loadEveModelPolicyCatalog({
            sessionClient: access.sessionClient,
            tenantId: access.tenantId,
            limit: 1,
          }),
        ]).then(
          ([gov, catalog]) =>
            [gov, catalog.activePolicy, catalog.budgetOverrides] as const,
        )
      : await Promise.all([
          loadEveGovernanceSnapshot({
            supabaseAdmin: access.supabaseAdmin,
            workerMode: true,
          }),
          loadEveModelPolicies({
            supabaseAdmin: access.supabaseAdmin,
            limit: 30,
          }),
          loadActiveEveModelBudgetOverrides({
            supabaseAdmin: access.supabaseAdmin,
          }),
        ]).then(
          ([gov, policies, budgetOverrides]) =>
            [
              gov,
              policies.find((policy) => policy.status === "active") ?? null,
              budgetOverrides,
            ] as const,
        );

  if (!governance || !activePolicy) {
    return null;
  }

  if (
    governance.source !== "persisted" ||
    !governance.releaseEnabled ||
    governance.emergencyOff ||
    governance.policyStatus !== "ready" ||
    governance.killSwitchState.all_automation ||
    governance.killSwitchState.active_runs ||
    governance.killSwitchState.dynamic_workflows
  ) {
    return null;
  }

  const specialist = EVE_SPECIALIST_CATALOG[input.specialistId];

  const modelResolution = resolveEveModelRole({
    governance,
    overrides,
    policy: activePolicy,
    requestedRole: specialist.modelRole,
    subagentName: specialist.id,
    usage: input.usage,
  });

  if (
    !modelResolution.allowed ||
    modelResolution.evalGate.suiteId !== specialist.evalGate.suiteId ||
    modelResolution.evalGate.minimumScoreBps <
      specialist.evalGate.minimumScoreBps
  ) {
    return null;
  }

  const approvalBudget = await executeEveRuntimePolicyConsult({
    actionId: input.actionId ?? "engineering.subagent.delegate",
    identity: access.identity,
    sessionId: input.sessionId,
    ...clientArgs,
    targetKey: `subagent:${input.specialistId}:session:${input.sessionId}`,
  });

  const activation = prepareEveRuntimeActivation({
    approvalBudget,
    governance,
    modelResolution,
  });

  return activation.enabled ? activation : null;
}
