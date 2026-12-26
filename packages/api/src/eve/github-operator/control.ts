import { traceEveAuditEvent } from "../audit";
import {
  EVE_GITHUB_WRITE_DOMAINS,
  recheckEveGovernance,
  runGovernedEveAction,
} from "../governance";
import {
  eveGithubOperationTargetKey,
  prepareEveGithubOperation,
} from "./guardrails";

import type { EveAuditPolicySnapshot } from "../audit/types";
import type { EveGovernanceBlockReason } from "../governance/types";
import type {
  EveGithubOperatorDependencies,
  EveGithubOperatorInput,
  EveGithubOperatorResult,
} from "./types";

export async function executeEveGithubOperation(
  rawInput: EveGithubOperatorInput,
  dependencies: EveGithubOperatorDependencies,
): Promise<EveGithubOperatorResult> {
  const { requiresApproval, ...input } = prepareEveGithubOperation(rawInput);
  const { request } = input;
  const target = `${input.owner}/${input.repo}:${request.operation}`;

  const auditBase = (policy: EveAuditPolicySnapshot, rationale: string) =>
    ({
      action: `github.operator.${request.operation}`,
      change: {
        operation: request.operation,
        fileCount:
          request.operation === "push_safe_fix"
            ? request.changedFiles.length
            : undefined,
      },
      decision: {
        rationale,
        risk: "External GitHub repository mutation",
        reversalOrFollowUp:
          "Revert the GitHub resource and disable GitHub actions in Mission Control.",
      },
      evidence: {
        issueNumber: "issueNumber" in request ? request.issueNumber : null,
        issueFirst:
          request.operation === "create_issue" || "issueNumber" in request,
        installationId: input.installationId,
      },
      identity: input.identity,
      modelRole: "engineering",
      policy,
      runId: input.runId,
      target,
      toolName: "github_operator",
    }) as const;

  const refuseForGovernance = async (
    reason: EveGovernanceBlockReason,
  ): Promise<EveGithubOperatorResult> => {
    await traceEveAuditEvent({
      store: dependencies.auditStore,
      event: {
        ...auditBase(
          { id: "eve-governance-kernel", status: "blocked" },
          reason,
        ),
        result: "blocked",
      },
    }).catch(() => undefined);

    return { executed: false, operation: request.operation, reason };
  };

  const recheckGovernance = () =>
    recheckEveGovernance(
      dependencies.governanceStore,
      EVE_GITHUB_WRITE_DOMAINS,
    );

  const governed = await runGovernedEveAction({
    accountableTrigger: input.accountableTrigger,
    action: `github.operator.${request.operation}`,
    domain: "github_actions",
    initiatedByProfileId: input.actorProfileId,
    runId: input.runId,
    store: dependencies.governanceStore,
    target,
    async effect() {
      const approvalId =
        request.operation === "push_safe_fix" ? request.approvalId : undefined;

      let policy = await dependencies.consultPolicy({
        approvalId,
        identity: input.identity,
        targetKey: eveGithubOperationTargetKey(input),
      });

      if (
        requiresApproval &&
        policy.decision === "allow" &&
        (!approvalId ||
          policy.actionId !== "engineering.github_operation.write" ||
          policy.consumedApprovalId !== approvalId.toLowerCase())
      ) {
        policy = { ...policy, decision: "deny", reason: "approval_required" };
      }

      const policyAudit = auditBase(
        { id: policy.actionId, status: policy.decision },
        policy.reason,
      );

      if (policy.decision !== "allow") {
        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: { ...policyAudit, result: "blocked" },
        });

        return {
          executed: false,
          operation: request.operation,
          reason: policy.reason,
        };
      }

      await traceEveAuditEvent({
        store: dependencies.auditStore,
        event: { ...policyAudit, result: "started" },
      });

      try {
        const outcome = await dependencies.performOperation(
          input,
          recheckGovernance,
        );

        if (!outcome.performed) {
          return await refuseForGovernance(outcome.reason);
        }

        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: { ...policyAudit, result: "succeeded" },
        });

        return {
          executed: true,
          operation: request.operation,
          resourceId: outcome.resourceId,
          resourceUrl: outcome.resourceUrl,
        };
      } catch (error) {
        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: { ...policyAudit, result: "failed" },
        }).catch(() => undefined);
        throw error;
      }
    },
  });

  return governed.executed
    ? governed.value
    : await refuseForGovernance(governed.reason);
}
