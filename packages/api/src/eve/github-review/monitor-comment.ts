import { classifyEveAdminMemoryExclusions } from "../admin-memory";
import { traceEveAuditEvent } from "../audit";
import {
  EVE_GITHUB_WRITE_DOMAINS,
  recheckEveGovernance,
  runGovernedEveAction,
} from "../governance";

import type { EvePolicyConsultResult } from "../approval-budget/types";
import type {
  EveAuditPolicySnapshot,
  EveAuditStore,
  EveVerifiedAuditIdentity,
} from "../audit/types";
import type { EveGovernanceEvaluation } from "../governance/kernel";
import type {
  EveGovernanceBlockReason,
  EveGovernanceStore,
} from "../governance/types";

export interface EveGithubMonitorCommentInput {
  accountableTrigger: string;
  body: string;
  dedupeKey: string;
  headSha: string;
  identity: EveVerifiedAuditIdentity;
  installationId: number;
  owner: "Asymmetric-al";
  pullRequestNumber: number;
  repo: "core";
  runId: string;
}

export type EveGithubMonitorCommentOutcome =
  | { posted: true; resourceId?: string; resourceUrl?: string }
  | { posted: false; reason: EveGovernanceBlockReason };

export interface EveGithubMonitorCommentDependencies {
  auditStore: EveAuditStore;
  consultPolicy: (input: {
    identity: EveVerifiedAuditIdentity;
    targetKey: string;
  }) => Promise<EvePolicyConsultResult>;
  governanceStore: EveGovernanceStore;
  postComment: (
    input: EveGithubMonitorCommentInput & { body: string },
    recheckGovernance: () => Promise<EveGovernanceEvaluation>,
  ) => Promise<EveGithubMonitorCommentOutcome>;
}

function prepareBody(input: EveGithubMonitorCommentInput): string {
  const body = input.body.trim();

  if (!body || body.length > 4000) {
    throw new Error("Engineering monitor comments require 1-4000 characters.");
  }

  if (classifyEveAdminMemoryExclusions(body).length > 0) {
    throw new Error("Engineering monitor comment crossed a data boundary.");
  }

  if (!/^[0-9a-f]{64}$/u.test(input.dedupeKey)) {
    throw new Error("Engineering monitor comment dedupe key is invalid.");
  }

  return `${body}\n\n<!-- eve:engineering-monitor:${input.dedupeKey} -->`;
}

export async function publishEveGithubMonitorComment(
  input: EveGithubMonitorCommentInput,
  dependencies: EveGithubMonitorCommentDependencies,
) {
  if (
    input.owner !== "Asymmetric-al" ||
    input.repo !== "core" ||
    !Number.isSafeInteger(input.installationId) ||
    input.installationId <= 0 ||
    !Number.isSafeInteger(input.pullRequestNumber) ||
    input.pullRequestNumber <= 0
  ) {
    throw new Error("Engineering monitor comments are restricted to Core PRs.");
  }

  const body = prepareBody(input);
  const target = `${input.owner}/${input.repo}#${input.pullRequestNumber}@${input.headSha}`;

  const auditBase = (policy: EveAuditPolicySnapshot, rationale: string) =>
    ({
      action: "github.review.monitor_comment",
      change: { commentRequested: true },
      decision: {
        rationale,
        risk: "External GitHub engineering-health comment",
        reversalOrFollowUp:
          "Delete the bot comment and engage the GitHub actions kill switch in the Eve operations workspace",
      },
      evidence: {
        headSha: input.headSha,
        pullRequestNumber: input.pullRequestNumber,
      },
      identity: input.identity,
      modelRole: "not_used",
      policy,
      runId: input.runId,
      target,
      toolName: "github.pull_request_comment",
    }) as const;

  const refuseForGovernance = async (reason: EveGovernanceBlockReason) => {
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

    return { published: false, reason } as const;
  };

  const recheckGovernance = () =>
    recheckEveGovernance(
      dependencies.governanceStore,
      EVE_GITHUB_WRITE_DOMAINS,
    );

  const governed = await runGovernedEveAction({
    accountableTrigger: input.accountableTrigger,
    action: "github.review.monitor_comment",
    domain: "github_actions",
    runId: input.runId,
    store: dependencies.governanceStore,
    target,
    async effect() {
      const policy = await dependencies.consultPolicy({
        identity: input.identity,
        targetKey: `engineering_monitor_comment:${input.dedupeKey}`,
      });

      const policyAudit = auditBase(
        { id: policy.actionId, status: policy.decision },
        policy.reason,
      );

      if (policy.decision !== "allow") {
        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: { ...policyAudit, result: "blocked" },
        });

        return { published: false, reason: policy.reason } as const;
      }

      await traceEveAuditEvent({
        store: dependencies.auditStore,
        event: { ...policyAudit, result: "started" },
      });

      try {
        const outcome = await dependencies.postComment(
          { ...input, body },
          recheckGovernance,
        );

        if (!outcome.posted) {
          return await refuseForGovernance(outcome.reason);
        }

        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: { ...policyAudit, result: "succeeded" },
        });

        return {
          published: true,
          resourceId: outcome.resourceId,
          resourceUrl: outcome.resourceUrl,
        } as const;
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
