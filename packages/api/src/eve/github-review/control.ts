import { createHash } from "node:crypto";

import { traceEveAuditEvent } from "../audit";
import {
  EVE_GITHUB_WRITE_DOMAINS,
  recheckEveGovernance,
  runGovernedEveAction,
} from "../governance";
import { prepareEveGithubReview } from "./review";

import type { EveAuditPolicySnapshot } from "../audit/types";
import type { EveGovernanceBlockReason } from "../governance/types";
import type {
  EveGithubReviewPublicationDependencies,
  EveGithubReviewPublicationInput,
  EveGithubReviewPublicationResult,
} from "./types";

function publicationTarget(input: EveGithubReviewPublicationInput): string {
  return `${input.owner}/${input.repo}#${input.pullRequestNumber}@${input.headSha}`;
}

function policyTargetKey(input: EveGithubReviewPublicationInput): string {
  const fingerprint = createHash("sha256")
    .update(publicationTarget(input))
    .digest("hex")
    .slice(0, 32);

  return `github_review:${fingerprint}`;
}

export async function publishEveGithubReview(
  input: EveGithubReviewPublicationInput,
  dependencies: EveGithubReviewPublicationDependencies,
): Promise<EveGithubReviewPublicationResult> {
  const preparedReview = prepareEveGithubReview({
    accountableLogin: input.accountableLogin,
    changedPaths: input.changedPaths,
    rawOutput: input.rawOutput,
  });

  const prepared = {
    ...preparedReview,
    body: `${preparedReview.body}\n<!-- eve:run:${input.runId} -->`,
  };

  const target = publicationTarget(input);

  const withheldEvent = (
    policy: EveAuditPolicySnapshot,
    rationale: string,
    reversalOrFollowUp: string,
  ) =>
    ({
      action: "github.review.publish",
      change: { published: false },
      decision: {
        rationale,
        risk: "External GitHub review publication",
        reversalOrFollowUp,
      },
      evidence: {
        changedFileCount: input.changedPaths.length,
        headSha: input.headSha,
      },
      identity: input.identity,
      modelRole: "review",
      policy,
      result: "blocked",
      runId: input.runId,
      target,
      toolName: "github.pull_request_review",
    }) as const;

  const refuseForGovernance = async (reason: EveGovernanceBlockReason) => {
    await traceEveAuditEvent({
      store: dependencies.auditStore,
      event: withheldEvent(
        { id: "eve-governance-kernel", status: "blocked" },
        reason,
        "Review the Eve stop switches in Mission Control.",
      ),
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
    action: "github.review.publish",
    domain: "github_actions",
    initiatedByProfileId: input.actorProfileId,
    runId: input.runId,
    store: dependencies.governanceStore,
    target,
    async effect() {
      const policy = await dependencies.consultPolicy({
        identity: input.identity,
        targetKey: policyTargetKey(input),
      });

      if (policy.decision !== "allow") {
        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: withheldEvent(
            { id: policy.actionId, status: policy.decision },
            policy.reason,
            "Review approval and budget policy in Mission Control.",
          ),
        });

        return { published: false, reason: policy.reason } as const;
      }

      const reviewFingerprint = createHash("sha256")
        .update(prepared.body)
        .digest("hex");

      const auditBase = {
        action: "github.review.publish",
        change: {
          findingCount: prepared.comments.length,
          reviewFingerprint,
        },
        decision: {
          rationale: policy.reason,
          risk: "External GitHub review publication",
          reversalOrFollowUp:
            "Dismiss the bot review and disable GitHub actions.",
        },
        evidence: {
          changedFileCount: input.changedPaths.length,
          headSha: input.headSha,
          protectedAreaRules: prepared.protectedAreas.flatMap(
            (area) => area.rules,
          ),
        },
        identity: input.identity,
        modelRole: "review",
        policy: { id: policy.actionId, status: policy.decision },
        runId: input.runId,
        target,
        toolName: "github.pull_request_review",
      } as const;

      await traceEveAuditEvent({
        store: dependencies.auditStore,
        event: { ...auditBase, result: "started" },
      });

      try {
        const outcome = await dependencies.postReview(
          prepared,
          recheckGovernance,
        );

        if (!outcome.posted) {
          return await refuseForGovernance(outcome.reason);
        }
      } catch (error) {
        await traceEveAuditEvent({
          store: dependencies.auditStore,
          event: { ...auditBase, result: "failed" },
        }).catch(() => undefined);
        throw error;
      }

      await traceEveAuditEvent({
        store: dependencies.auditStore,
        event: { ...auditBase, result: "succeeded" },
      });

      return {
        published: true,
        findingCount: prepared.comments.length,
        protectedAreaCount: prepared.protectedAreas.length,
      } as const;
    },
  });

  return governed.executed
    ? governed.value
    : await refuseForGovernance(governed.reason);
}

export async function authorizeEveGithubReviewTrigger(input: {
  accountableTrigger: string;
  actorProfileId: string;
  governanceStore: EveGithubReviewPublicationDependencies["governanceStore"];
  runId: string;
  target: string;
}): Promise<boolean> {
  const result = await runGovernedEveAction({
    accountableTrigger: input.accountableTrigger,
    action: "github.review.trigger",
    domain: "github_actions",
    initiatedByProfileId: input.actorProfileId,
    runId: input.runId,
    store: input.governanceStore,
    target: input.target,
    effect: () => true,
  });

  return result.executed;
}
