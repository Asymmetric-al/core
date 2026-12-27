import type {
  EveGovernanceBlockReason,
  EveGovernanceDecisionRecord,
  EveGovernanceSnapshot,
  EveGovernanceStore,
  EveAutonomousDomain,
} from "./types";

export type EveGovernanceEvaluation =
  | { allowed: true; reason: "governance_allowed" }
  | { allowed: false; reason: EveGovernanceBlockReason };

export function evaluateEveGovernance(
  snapshot: EveGovernanceSnapshot,
  input: { domain: EveAutonomousDomain; approvalGranted?: boolean },
): EveGovernanceEvaluation {
  if (snapshot.emergencyOff) {
    return { allowed: false, reason: "emergency_off" };
  }

  if (!snapshot.releaseEnabled) {
    return { allowed: false, reason: "release_disabled" };
  }

  if (snapshot.killSwitchState.all_automation) {
    return { allowed: false, reason: "kill_switch_active" };
  }

  if (snapshot.killSwitchState[input.domain]) {
    return { allowed: false, reason: "kill_switch_active" };
  }

  if (
    snapshot.killSwitchState.force_approval &&
    input.approvalGranted !== true
  ) {
    return { allowed: false, reason: "approval_required" };
  }

  if (snapshot.policyStatus !== "ready") {
    return { allowed: false, reason: "policy_not_ready" };
  }

  return { allowed: true, reason: "governance_allowed" };
}

export const EVE_GITHUB_WRITE_DOMAINS = [
  "github_actions",
  "active_runs",
  "production_writes",
] as const satisfies readonly EveAutonomousDomain[];

export async function recheckEveGovernance(
  store: EveGovernanceStore,
  domains: readonly EveAutonomousDomain[],
): Promise<EveGovernanceEvaluation> {
  const snapshot = await store.loadSnapshot().catch(() => null);

  if (!snapshot) {
    return { allowed: false, reason: "governance_unavailable" };
  }

  for (const domain of domains) {
    const evaluation = evaluateEveGovernance(snapshot, { domain });

    if (!evaluation.allowed) {
      return evaluation;
    }
  }

  return { allowed: true, reason: "governance_allowed" };
}

async function tryRecordBlockedDecision(
  store: EveGovernanceStore,
  record: EveGovernanceDecisionRecord,
): Promise<void> {
  try {
    await store.recordDecision(record);
  } catch {
    // The action is already blocked. A recorder outage must never turn the
    // blocked result into an exception that a caller could mistake for retryable
    // authorization or use to reach the effect directly.
  }
}

export async function recordEveRunOutcome(
  store: EveGovernanceStore,
  record: EveGovernanceDecisionRecord & { status: "completed" | "failed" },
): Promise<void> {
  try {
    await store.recordDecision(record);
  } catch {
    try {
      await store.recordDecision(record);
    } catch {
      console.warn("Eve run summary update unconfirmed", {
        runId: record.id,
        status: record.status,
      });
    }
  }
}

export async function runGovernedEveAction<Value>(input: {
  action: string;
  domain: EveAutonomousDomain;
  approvalGranted?: boolean;
  target?: string;
  store: EveGovernanceStore;
  effect: () => Promise<Value> | Value;
  runId?: string;
  initiatedByProfileId?: string;
  accountableTrigger?: string;
}): Promise<
  | { executed: false; reason: EveGovernanceBlockReason }
  | { executed: true; value: Value }
> {
  const runId = input.runId ?? crypto.randomUUID();
  let snapshot: EveGovernanceSnapshot | null = null;

  try {
    snapshot = await input.store.loadSnapshot();
  } catch {
    // A read failure is indistinguishable from unavailable governance for
    // authorization purposes and therefore fails closed.
  }

  if (!snapshot) {
    await tryRecordBlockedDecision(input.store, {
      id: runId,
      action: input.action,
      target: input.target,
      decision: "blocked",
      reason: "governance_unavailable",
      status: "skipped",
      initiatedByProfileId: input.initiatedByProfileId,
      accountableTrigger: input.accountableTrigger,
    });

    return { executed: false, reason: "governance_unavailable" };
  }

  const domainEvaluation = evaluateEveGovernance(snapshot, {
    domain: input.domain,
    approvalGranted: input.approvalGranted,
  });

  const evaluation = domainEvaluation.allowed
    ? evaluateEveGovernance(snapshot, {
        domain: "active_runs",
        approvalGranted: input.approvalGranted,
      })
    : domainEvaluation;

  if (!evaluation.allowed) {
    await tryRecordBlockedDecision(input.store, {
      id: runId,
      action: input.action,
      target: input.target,
      decision: "blocked",
      reason: evaluation.reason,
      status: "skipped",
      stateVersion: snapshot.stateVersion,
      initiatedByProfileId: input.initiatedByProfileId,
      accountableTrigger: input.accountableTrigger,
    });

    return { executed: false, reason: evaluation.reason };
  }

  const startedRecord: EveGovernanceDecisionRecord = {
    id: runId,
    action: input.action,
    target: input.target,
    decision: "allowed",
    reason: "governance_allowed",
    status: "started",
    stateVersion: snapshot.stateVersion,
    initiatedByProfileId: input.initiatedByProfileId,
    accountableTrigger: input.accountableTrigger,
  };

  try {
    await input.store.recordDecision(startedRecord);
  } catch {
    return { executed: false, reason: "decision_record_failed" };
  }

  let value: Value;

  try {
    value = await input.effect();
  } catch (error) {
    await recordEveRunOutcome(input.store, {
      ...startedRecord,
      status: "failed",
    });
    throw error;
  }

  await recordEveRunOutcome(input.store, {
    ...startedRecord,
    status: "completed",
  });

  return { executed: true, value };
}
