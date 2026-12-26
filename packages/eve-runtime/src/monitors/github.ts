import { createGithubBotEveAuditIdentity } from "@asym/api/eve/audit";
import { executeEveGithubOperation } from "@asym/api/eve/github-operator";
import { publishEveGithubMonitorComment } from "@asym/api/eve/github-review";
import { z } from "zod";

import { EVE_GITHUB_BOT_ACCOUNT_ID } from "../github/authorize-trigger";
import { eveGithubRequest } from "../github/client";
import { performEveGithubOperation } from "../github/operator";
import { isString } from "../value-guards";
import { IncompleteMonitorReadError, monitorGithubPages } from "./pages";

import type { EveMonitorGithubReader } from "./collect";
import type { EvePolicyConsultResult } from "@asym/api/eve/approval-budget";
import type { EveAuditStore } from "@asym/api/eve/audit";
import type {
  EveEngineeringFinding,
  EveEngineeringMonitorConfig,
} from "@asym/api/eve/engineering-monitors";
import type { EveGithubMonitorCommentOutcome } from "@asym/api/eve/github-review";
import type {
  EveGovernanceEvaluation,
  EveGovernanceStore,
} from "@asym/api/eve/governance";

const severityRank = { low: 0, medium: 1, high: 2, critical: 3 } as const;

const githubJson = z.json();

const pullRequestHeadResponse = z.object({
  head: z.object({ sha: z.string().optional() }).optional(),
});

const issueCommentsResponse = z.array(
  z.object({
    body: z.string(),
    html_url: z.string().optional(),
    id: z.number().int().positive(),
    user: z
      .object({ id: z.number().int().positive(), type: z.string() })
      .nullish(),
  }),
);

const createdCommentResponse = z.object({
  html_url: z.string().optional(),
  id: z.number(),
});

export function createEveMonitorGithubReader(
  installationId: number,
): EveMonitorGithubReader {
  return async (path) =>
    (
      await eveGithubRequest(
        { installationId, method: "GET", path },
        githubJson,
      )
    ).body;
}

function stableRunId(dedupeKey: string): string {
  const hex = dedupeKey.slice(0, 32);

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function evidenceUrl(finding: EveEngineeringFinding): string {
  const safeUrl = finding.safeEvidence.safeUrl;

  return isString(safeUrl) ? safeUrl : "https://github.com/Asymmetric-al/core";
}

function pullRequestNumber(finding: EveEngineeringFinding): number | null {
  const match = /^pull-request:(\d+)$/u.exec(finding.targetId);

  return match?.[1] ? Number(match[1]) : null;
}

async function postDeduplicatedComment(input: {
  body: string;
  dedupeKey: string;
  headSha: string;
  installationId: number;
  pullRequestNumber: number;
  recheckGovernance: () => Promise<EveGovernanceEvaluation>;
}): Promise<EveGithubMonitorCommentOutcome> {
  const root = `/repos/Asymmetric-al/core`;

  async function verifyHead() {
    const pull = await eveGithubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${root}/pulls/${input.pullRequestNumber}`,
      },
      pullRequestHeadResponse,
    );

    if (pull.body.head?.sha !== input.headSha) {
      throw new IncompleteMonitorReadError(
        "Engineering monitor comment target revision is stale.",
        "stale_revision",
      );
    }
  }

  await verifyHead();

  const marker = `<!-- eve:engineering-monitor:${input.dedupeKey} -->`;
  const commentsPath = `${root}/issues/${input.pullRequestNumber}/comments`;

  async function readComments(path: string) {
    const response = await eveGithubRequest(
      { installationId: input.installationId, method: "GET", path },
      githubJson,
    );

    const parsed = issueCommentsResponse.safeParse(response.body);

    if (!parsed.success) {
      throw new IncompleteMonitorReadError(
        "Engineering monitor comments returned an unexpected response.",
      );
    }

    return parsed.data;
  }

  let pages = 0;
  let unknownAuthor = false;

  for await (const comments of monitorGithubPages(commentsPath, readComments)) {
    pages += 1;

    for (const comment of comments) {
      if (!comment.body.includes(marker)) {
        continue;
      }

      if (!comment.user) {
        unknownAuthor = true;
        continue;
      }

      if (
        comment.user.type === "Bot" &&
        comment.user.id === EVE_GITHUB_BOT_ACCOUNT_ID
      ) {
        return {
          posted: true,
          resourceId: String(comment.id),
          resourceUrl: comment.html_url,
        };
      }
    }
  }

  if (unknownAuthor) {
    throw new IncompleteMonitorReadError(
      "Engineering monitor comment author is unknown.",
    );
  }

  if (pages > 1) {
    await verifyHead();
  }

  const recheck = await input.recheckGovernance();

  if (!recheck.allowed) {
    return { posted: false, reason: recheck.reason };
  }

  const created = await eveGithubRequest(
    {
      body: { body: input.body },
      installationId: input.installationId,
      method: "POST",
      path: commentsPath,
    },
    createdCommentResponse,
  );

  return {
    posted: true,
    resourceId: String(created.body.id),
    resourceUrl: created.body.html_url,
  };
}

export async function runEveEngineeringMonitorFollowup(input: {
  auditStore: EveAuditStore;
  config: EveEngineeringMonitorConfig;
  finding: EveEngineeringFinding;
  governanceStore: EveGovernanceStore;
  installationId: number;
  policyConsult: (
    actionId: "engineering.github_operation.write",
    targetKey: string,
  ) => Promise<EvePolicyConsultResult>;
}) {
  const destination = input.config.destinationPolicy;

  if (
    destination.kind === "none" ||
    severityRank[input.finding.severity] <
      severityRank[destination.minimumSeverity]
  ) {
    return {
      executed: false,
      reason: "destination_policy_suppressed",
    } as const;
  }

  const identity = createGithubBotEveAuditIdentity({
    botId:
      process.env.EVE_GITHUB_APP_SLUG?.trim() ||
      process.env.GITHUB_APP_SLUG?.trim() ||
      "eve-asymmetric[bot]",
    initiatorId: input.config.id,
    initiatorType: "schedule",
    tenantId: input.config.tenantId,
  });

  const runId = stableRunId(input.finding.dedupeKey);
  const accountableTrigger = `schedule:${input.config.id}`;

  if (destination.kind === "comment") {
    const number = pullRequestNumber(input.finding);

    if (number === null || number <= 0) {
      return { executed: false, reason: "comment_target_is_not_pr" } as const;
    }

    return await publishEveGithubMonitorComment(
      {
        accountableTrigger,
        body: `Eve observed a governed engineering-health finding (${input.finding.signalType}, ${input.finding.severity}).\n\n${input.finding.decisionSummary}`,
        dedupeKey: input.finding.dedupeKey,
        headSha: input.finding.targetRevision,
        identity,
        installationId: input.installationId,
        owner: "Asymmetric-al",
        pullRequestNumber: number,
        repo: "core",
        runId,
      },
      {
        auditStore: input.auditStore,
        governanceStore: input.governanceStore,
        consultPolicy: ({ targetKey }) =>
          input.policyConsult("engineering.github_operation.write", targetKey),
        postComment: (comment, recheckGovernance) =>
          postDeduplicatedComment({
            body: comment.body,
            dedupeKey: comment.dedupeKey,
            headSha: comment.headSha,
            installationId: comment.installationId,
            pullRequestNumber: comment.pullRequestNumber,
            recheckGovernance,
          }),
      },
    );
  }

  return await executeEveGithubOperation(
    {
      accountableTrigger,
      identity,
      installationId: input.installationId,
      owner: "Asymmetric-al",
      repo: "core",
      request: {
        operation: "create_issue",
        title: `[Eve monitor] ${input.finding.signalType}: ${input.finding.targetId}`,
        body: `${input.finding.decisionSummary}\n\nSeverity: ${input.finding.severity}\nEvidence: ${evidenceUrl(input.finding)}`,
      },
      runId,
    },
    {
      auditStore: input.auditStore,
      governanceStore: input.governanceStore,
      consultPolicy: ({ targetKey }) =>
        input.policyConsult("engineering.github_operation.write", targetKey),
      performOperation: performEveGithubOperation,
    },
  );
}
