import { createHash } from "node:crypto";

import { traceEveAuditEvent } from "../audit";
import { recheckEveGovernance, runGovernedEveAction } from "../governance";
import { evaluateEveStrictAutoMerge } from "./policy";

import type { EveGovernanceEvaluation } from "../governance";
import type {
  EveStrictAutoMergeDependencies,
  EveStrictAutoMergeEscalation,
  EveStrictAutoMergeEvidence,
  EveStrictAutoMergeInput,
  EveStrictAutoMergeResult,
} from "./types";

const SHA_PATTERN = /^[0-9a-f]{40}$/u;

const GITHUB_WRITE_DOMAINS = [
  "github_actions",
  "active_runs",
  "production_writes",
] as const;

function validateInput(input: EveStrictAutoMergeInput): void {
  if (input.owner !== "Asymmetric-al" || input.repo !== "core") {
    throw new Error(
      "Eve strict auto-merge is restricted to Asymmetric-al/core.",
    );
  }

  if (
    !Number.isSafeInteger(input.installationId) ||
    input.installationId <= 0
  ) {
    throw new Error("Eve strict auto-merge requires a GitHub installation ID.");
  }

  if (
    !Number.isSafeInteger(input.pullRequestNumber) ||
    input.pullRequestNumber <= 0
  ) {
    throw new Error("Eve strict auto-merge requires a pull-request number.");
  }

  if (!SHA_PATTERN.test(input.expectedHeadSha)) {
    throw new Error("Eve strict auto-merge requires a full expected head SHA.");
  }
}

export function eveStrictAutoMergeTargetKey(
  input: EveStrictAutoMergeInput,
): string {
  const fingerprint = createHash("sha256")
    .update(
      `${input.owner}/${input.repo}#${input.pullRequestNumber}@${input.expectedHeadSha}`,
    )
    .digest("hex")
    .slice(0, 32);

  return `github_merge:${fingerprint}`;
}

function target(input: EveStrictAutoMergeInput): string {
  return `${input.owner}/${input.repo}#${input.pullRequestNumber}@${input.expectedHeadSha}`;
}

function auditBase(input: {
  evidence?: EveStrictAutoMergeEvidence;
  mergeInput: EveStrictAutoMergeInput;
  policyId: string;
  policyStatus: string;
  rationale: string;
}) {
  return {
    action: "github.strict_auto_merge",
    change: {
      merged: false,
      pullRequestNumber: input.mergeInput.pullRequestNumber,
    },
    decision: {
      rationale: input.rationale,
      risk: "Landing code on the protected develop branch",
      reversalOrFollowUp:
        "Revert the merge commit or disable GitHub actions in Mission Control.",
    },
    evidence: {
      headSha: input.mergeInput.expectedHeadSha,
      protectedAreaRules:
        input.evidence?.protectedAreas.flatMap((area) => area.rules) ?? [],
      requiredCheckCount:
        input.evidence?.protection?.requiredChecks.length ?? 0,
      requiredReviewCount:
        input.evidence?.protection?.requiredApprovingReviewCount ?? 0,
    },
    identity: input.mergeInput.identity,
    modelRole: "engineering",
    policy: { id: input.policyId, status: input.policyStatus },
    runId: input.mergeInput.runId,
    target: target(input.mergeInput),
    toolName: "github_strict_auto_merge",
  } as const;
}

async function refuseForGovernance(input: {
  dependencies: EveStrictAutoMergeDependencies;
  evidence?: EveStrictAutoMergeEvidence;
  mergeInput: EveStrictAutoMergeInput;
  reason: string;
}): Promise<EveStrictAutoMergeResult> {
  await traceEveAuditEvent({
    store: input.dependencies.auditStore,
    event: {
      ...auditBase({
        evidence: input.evidence,
        mergeInput: input.mergeInput,
        policyId: "eve-governance-kernel",
        policyStatus: "blocked",
        rationale: input.reason,
      }),
      result: "blocked",
    },
  }).catch(() => undefined);

  return {
    merged: false,
    pullRequestNumber: input.mergeInput.pullRequestNumber,
    reasons: [input.reason],
  };
}

async function escalateAndAudit(input: {
  audit: ReturnType<typeof auditBase>;
  dependencies: EveStrictAutoMergeDependencies;
  evidence: EveStrictAutoMergeEvidence;
  mergeInput: EveStrictAutoMergeInput;
  reasons: readonly string[];
  recheckGovernance: () => Promise<EveGovernanceEvaluation>;
}): Promise<EveStrictAutoMergeResult> {
  let escalation: EveStrictAutoMergeEscalation;

  try {
    escalation = await input.dependencies.escalate({
      evidence: input.evidence,
      reasons: input.reasons,
      recheckGovernance: input.recheckGovernance,
    });
  } catch (error) {
    await traceEveAuditEvent({
      store: input.dependencies.auditStore,
      event: { ...input.audit, result: "failed" },
    }).catch(() => undefined);
    throw error;
  }

  if (!escalation.escalated) {
    return await refuseForGovernance({
      dependencies: input.dependencies,
      evidence: input.evidence,
      mergeInput: input.mergeInput,
      reason: escalation.reason,
    });
  }

  await traceEveAuditEvent({
    store: input.dependencies.auditStore,
    event: { ...input.audit, result: "blocked" },
  });

  return {
    merged: false,
    pullRequestNumber: input.evidence.pullRequestNumber,
    reasons: [...input.reasons],
    resourceUrl: input.evidence.pullRequestUrl,
  };
}

export async function executeEveStrictAutoMerge(
  input: EveStrictAutoMergeInput,
  dependencies: EveStrictAutoMergeDependencies,
): Promise<EveStrictAutoMergeResult> {
  validateInput(input);

  const recheckGovernance = () =>
    recheckEveGovernance(dependencies.governanceStore, GITHUB_WRITE_DOMAINS);

  const governed = await runGovernedEveAction({
    accountableTrigger: input.accountableTrigger,
    action: "github.strict_auto_merge",
    domain: "github_actions",
    initiatedByProfileId: input.actorProfileId,
    runId: input.runId,
    store: dependencies.governanceStore,
    target: target(input),
    async effect() {
      const policy = await dependencies.consultPolicy({
        identity: input.identity,
        targetKey: eveStrictAutoMergeTargetKey(input),
      });

      const base = auditBase({
        mergeInput: input,
        policyId: policy.actionId,
        policyStatus: policy.decision,
        rationale: policy.reason,
      });

      if (policy.decision !== "allow") {
        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: { ...base, result: "blocked" },
        });

        return {
          merged: false,
          pullRequestNumber: input.pullRequestNumber,
          reasons: [policy.reason],
        };
      }

      const evidence = await dependencies.inspect(input);
      const decision = evaluateEveStrictAutoMerge(evidence);

      const evidenceAudit = auditBase({
        evidence,
        mergeInput: input,
        policyId: policy.actionId,
        policyStatus: policy.decision,
        rationale:
          decision.outcome === "merge"
            ? "strict_safe_policy_passed"
            : decision.outcome,
      });

      if (decision.outcome === "already_merged") {
        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: { ...evidenceAudit, result: "skipped" },
        });

        return {
          alreadyMerged: true,
          merged: true,
          pullRequestNumber: input.pullRequestNumber,
          reasons: [],
          resourceUrl: evidence.pullRequestUrl,
        };
      }

      if (decision.outcome === "escalate") {
        return await escalateAndAudit({
          audit: {
            ...evidenceAudit,
            decision: {
              ...evidenceAudit.decision,
              rationale: decision.reasons.join(","),
            },
          },
          dependencies,
          evidence,
          mergeInput: input,
          reasons: decision.reasons,
          recheckGovernance,
        });
      }

      await traceEveAuditEvent({
        store: dependencies.auditStore,
        event: { ...evidenceAudit, result: "started" },
      });

      const recheck = await recheckGovernance();

      if (!recheck.allowed) {
        return await refuseForGovernance({
          dependencies,
          evidence,
          mergeInput: input,
          reason: recheck.reason,
        });
      }

      const merged = await dependencies.merge({ evidence, request: input });

      if (!merged.merged) {
        return await escalateAndAudit({
          audit: {
            ...evidenceAudit,
            decision: {
              ...evidenceAudit.decision,
              rationale: merged.message ?? "merge_api_rejected",
            },
          },
          dependencies,
          evidence,
          mergeInput: input,
          reasons: ["merge_api_rejected"],
          recheckGovernance,
        });
      }

      await traceEveAuditEvent({
        store: dependencies.auditStore,
        event: {
          ...evidenceAudit,
          change: {
            merged: true,
            pullRequestNumber: input.pullRequestNumber,
            resourceId: merged.resourceId,
          },
          result: "succeeded",
        },
      });

      return {
        merged: true,
        pullRequestNumber: input.pullRequestNumber,
        reasons: [],
        resourceId: merged.resourceId,
        resourceUrl: merged.resourceUrl ?? evidence.pullRequestUrl,
      };
    },
  });

  if (!governed.executed) {
    return await refuseForGovernance({
      dependencies,
      mergeInput: input,
      reason: governed.reason,
    });
  }

  return governed.value;
}

export async function authorizeEveStrictAutoMergeTrigger(input: {
  accountableTrigger: string;
  actorProfileId: string;
  governanceStore: EveStrictAutoMergeDependencies["governanceStore"];
  runId: string;
  target: string;
}): Promise<boolean> {
  const result = await runGovernedEveAction({
    accountableTrigger: input.accountableTrigger,
    action: "github.strict_auto_merge.trigger",
    domain: "github_actions",
    initiatedByProfileId: input.actorProfileId,
    runId: input.runId,
    store: input.governanceStore,
    target: input.target,
    effect: () => true,
  });

  return result.executed;
}
