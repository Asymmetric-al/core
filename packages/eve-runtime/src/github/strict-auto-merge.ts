import { detectEveGithubProtectedAreas } from "@asym/api/eve/github-review";
import { z } from "zod";

import {
  eveGithubRequest,
  githubPathPart,
  nullWhenGithubStatus,
} from "./client";
import { isString } from "../value-guards";

import type { EveGovernanceEvaluation } from "@asym/api/eve/governance";
import type {
  EveGithubBranchProtectionEvidence,
  EveGithubObservedCheck,
  EveGithubObservedReview,
  EveStrictAutoMergeEscalation,
  EveStrictAutoMergeEvidence,
  EveStrictAutoMergeInput,
} from "@asym/api/eve/strict-auto-merge";

const ignoredResponse = z.unknown();

const pullRequestResponse = z.object({
  base: z.object({ ref: z.string().optional() }).optional(),
  body: z.string().nullish(),
  draft: z.boolean().optional(),
  head: z
    .object({ ref: z.string().optional(), sha: z.string().optional() })
    .optional(),
  html_url: z.string().optional(),
  mergeable: z.boolean().nullish(),
  mergeable_state: z.string().optional(),
  merged: z.boolean().optional(),
  state: z.string().optional(),
});

const enabledSetting = z.object({ enabled: z.boolean().optional() });

const branchProtectionResponse = z.object({
  enforce_admins: enabledSetting.optional(),
  required_conversation_resolution: enabledSetting.optional(),
  required_pull_request_reviews: z
    .object({
      bypass_pull_request_allowances: z
        .object({
          apps: z.array(z.unknown()).optional(),
          teams: z.array(z.unknown()).optional(),
          users: z.array(z.unknown()).optional(),
        })
        .optional(),
      dismiss_stale_reviews: z.boolean().optional(),
      require_code_owner_reviews: z.boolean().optional(),
      require_last_push_approval: z.boolean().optional(),
      required_approving_review_count: z.number().optional(),
    })
    .nullish(),
  required_status_checks: z
    .object({
      checks: z
        .array(
          z.object({
            app_id: z.number().nullish(),
            context: z.unknown().optional(),
          }),
        )
        .optional(),
      contexts: z.array(z.string()).optional(),
      strict: z.boolean().optional(),
    })
    .nullish(),
});

type BranchProtectionResponse = z.output<typeof branchProtectionResponse>;

const issueResponse = z.object({ pull_request: z.unknown().optional() });

const changedFilesResponse = z.array(
  z.object({ filename: z.unknown().optional() }),
);

const rulesetsResponse = z.array(z.unknown());

const checkRunsResponse = z.object({
  check_runs: z
    .array(
      z.object({
        app: z.object({ id: z.number().optional() }).nullish(),
        conclusion: z.string().nullish(),
        name: z.unknown().optional(),
        status: z.string().nullish(),
      }),
    )
    .optional(),
});

const commitStatusesResponse = z.object({
  statuses: z
    .array(
      z.object({
        context: z.unknown().optional(),
        state: z.string().nullish(),
      }),
    )
    .optional(),
});

const reviewsResponse = z.array(
  z.object({
    commit_id: z.string().nullish(),
    state: z.unknown().optional(),
    submitted_at: z.string().nullish(),
    user: z
      .object({
        login: z.unknown().optional(),
        type: z.string().nullish(),
      })
      .nullish(),
  }),
);

const issueCommentsResponse = z.array(z.object({ body: z.string().nullish() }));

const mergeResponse = z.object({
  merged: z.boolean().optional(),
  message: z.string().optional(),
  sha: z.string().optional(),
});

function root(input: EveStrictAutoMergeInput): string {
  return `/repos/${githubPathPart(input.owner)}/${githubPathPart(input.repo)}`;
}

function parseIssueNumber(headRef: string): number | undefined {
  const match = /^eve\/issue-(\d+)-[A-Za-z0-9._/-]+$/u.exec(headRef);

  if (!match) {
    return undefined;
  }

  const issueNumber = Number(match[1]);

  return Number.isSafeInteger(issueNumber) && issueNumber > 0
    ? issueNumber
    : undefined;
}

function bodyClosesIssue(
  body: string,
  issueNumber: number | undefined,
): boolean {
  if (issueNumber === undefined) {
    return false;
  }

  return new RegExp(`Closes #${issueNumber}(?!\\d)`, "u").test(body);
}

async function issueExists(
  input: EveStrictAutoMergeInput,
  issueNumber: number | undefined,
): Promise<boolean> {
  if (issueNumber === undefined) {
    return false;
  }

  const issue = await nullWhenGithubStatus(
    eveGithubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${root(input)}/issues/${issueNumber}`,
      },
      issueResponse,
    ),
    [404],
  );

  return issue !== null && issue.body.pull_request === undefined;
}

async function changedPaths(input: EveStrictAutoMergeInput): Promise<{
  complete: boolean;
  paths: string[];
}> {
  const paths: string[] = [];

  for (let page = 1; page <= 30; page += 1) {
    const response = await eveGithubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${root(input)}/pulls/${input.pullRequestNumber}/files?per_page=100&page=${page}`,
      },
      changedFilesResponse,
    );

    for (const file of response.body) {
      if (isString(file.filename)) {
        paths.push(file.filename);
      }
    }

    if (response.body.length < 100) {
      return { complete: true, paths: [...new Set(paths)] };
    }
  }

  return { complete: false, paths: [...new Set(paths)] };
}

function protectionEvidence(
  protection: BranchProtectionResponse,
): EveGithubBranchProtectionEvidence {
  const review = protection.required_pull_request_reviews;
  const bypass = review?.bypass_pull_request_allowances;
  const checkSettings = protection.required_status_checks;

  const checks = checkSettings?.checks?.flatMap((check) =>
    isString(check.context)
      ? [{ appId: check.app_id, context: check.context }]
      : [],
  );

  const requiredChecks =
    checks && checks.length > 0
      ? checks
      : (checkSettings?.contexts ?? []).map((context) => ({ context }));

  return {
    bypassAllowanceCount:
      (bypass?.apps?.length ?? 0) +
      (bypass?.teams?.length ?? 0) +
      (bypass?.users?.length ?? 0),
    dismissStaleReviews: review?.dismiss_stale_reviews === true,
    enforceAdmins: protection.enforce_admins?.enabled === true,
    requireCodeOwnerReviews: review?.require_code_owner_reviews === true,
    requireLastPushApproval: review?.require_last_push_approval === true,
    requiredApprovingReviewCount: review?.required_approving_review_count ?? 0,
    requiredChecks,
    requiredConversationResolution:
      protection.required_conversation_resolution?.enabled === true,
    strictStatusChecks: checkSettings?.strict === true,
  };
}

async function loadProtection(
  input: EveStrictAutoMergeInput,
  baseBranch: string,
): Promise<EveGithubBranchProtectionEvidence | null> {
  const response = await nullWhenGithubStatus(
    eveGithubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${root(input)}/branches/${githubPathPart(baseBranch)}/protection`,
      },
      branchProtectionResponse,
    ),
    [404],
  );

  return response ? protectionEvidence(response.body) : null;
}

async function activeRulesetCount(
  input: EveStrictAutoMergeInput,
  baseBranch: string,
): Promise<number> {
  const response = await nullWhenGithubStatus(
    eveGithubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${root(input)}/rules/branches/${githubPathPart(baseBranch)}`,
      },
      rulesetsResponse,
    ),
    [404],
  );

  return response ? response.body.length : 1;
}

async function observedChecks(
  input: EveStrictAutoMergeInput,
  headSha: string,
): Promise<EveGithubObservedCheck[]> {
  const checks: EveGithubObservedCheck[] = [];

  for (let page = 1; page <= 30; page += 1) {
    const response = await eveGithubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${root(input)}/commits/${headSha}/check-runs?per_page=100&page=${page}`,
      },
      checkRunsResponse,
    );

    const runs = response.body.check_runs ?? [];

    for (const run of runs) {
      if (!isString(run.name)) {
        continue;
      }

      checks.push({
        appId: run.app?.id,
        conclusion: run.conclusion,
        context: run.name,
        status: run.status,
      });
    }

    if (runs.length < 100) {
      break;
    }
  }

  const statuses = await eveGithubRequest(
    {
      installationId: input.installationId,
      method: "GET",
      path: `${root(input)}/commits/${headSha}/status?per_page=100`,
    },
    commitStatusesResponse,
  );

  for (const status of statuses.body.statuses ?? []) {
    if (!isString(status.context)) {
      continue;
    }

    checks.push({ context: status.context, state: status.state });
  }

  return checks;
}

async function observedReviews(
  input: EveStrictAutoMergeInput,
): Promise<EveGithubObservedReview[]> {
  const reviews: EveGithubObservedReview[] = [];

  for (let page = 1; page <= 30; page += 1) {
    const response = await eveGithubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${root(input)}/pulls/${input.pullRequestNumber}/reviews?per_page=100&page=${page}`,
      },
      reviewsResponse,
    );

    for (const review of response.body) {
      const login = review.user?.login;

      if (!isString(login) || !isString(review.state)) {
        continue;
      }

      reviews.push({
        commitId: review.commit_id,
        login,
        state: review.state,
        submittedAt: review.submitted_at,
        userType: review.user?.type,
      });
    }

    if (response.body.length < 100) {
      break;
    }
  }

  return reviews;
}

export async function inspectEveStrictAutoMerge(
  input: EveStrictAutoMergeInput,
): Promise<EveStrictAutoMergeEvidence> {
  const pull = await eveGithubRequest(
    {
      installationId: input.installationId,
      method: "GET",
      path: `${root(input)}/pulls/${input.pullRequestNumber}`,
    },
    pullRequestResponse,
  );

  const baseBranch = pull.body.base?.ref ?? "";
  const headRef = pull.body.head?.ref ?? "";
  const headSha = pull.body.head?.sha ?? "";
  const issueNumber = parseIssueNumber(headRef);
  const paths = await changedPaths(input);

  const [issueVerified, protection, rulesetCount, checks, reviews] =
    await Promise.all([
      issueExists(input, issueNumber),
      loadProtection(input, baseBranch),
      activeRulesetCount(input, baseBranch),
      observedChecks(input, headSha),
      observedReviews(input),
    ]);

  return {
    activeRulesetCount: rulesetCount,
    baseBranch,
    changedPathsComplete: paths.complete,
    draft: pull.body.draft === true,
    expectedHeadSha: input.expectedHeadSha,
    headSha,
    issueBranchVerified: issueVerified,
    issueLinkVerified:
      issueVerified &&
      isString(pull.body.body) &&
      bodyClosesIssue(pull.body.body, issueNumber),
    issueNumber,
    mergeable: pull.body.mergeable ?? null,
    mergeableState: pull.body.mergeable_state ?? "unknown",
    merged: pull.body.merged === true,
    observedChecks: checks,
    observedReviews: reviews,
    open: pull.body.state === "open",
    protectedAreas: detectEveGithubProtectedAreas(paths.paths),
    protection,
    pullRequestNumber: input.pullRequestNumber,
    pullRequestUrl: pull.body.html_url,
  };
}

function escapeInlineCode(value: string): string {
  return value.replaceAll("`", "ˋ");
}

export async function escalateEveStrictAutoMerge(input: {
  evidence: EveStrictAutoMergeEvidence;
  installationId: number;
  owner: string;
  repo: string;
  accountableLogin: string;
  reasons: readonly string[];
  recheckGovernance: () => Promise<EveGovernanceEvaluation>;
}): Promise<EveStrictAutoMergeEscalation> {
  const marker = `<!-- eve:strict-auto-merge:${input.evidence.pullRequestNumber}:${input.evidence.headSha} -->`;
  const repositoryRoot = `/repos/${githubPathPart(input.owner)}/${githubPathPart(input.repo)}`;

  for (let page = 1; page <= 30; page += 1) {
    const comments = await eveGithubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${repositoryRoot}/issues/${input.evidence.pullRequestNumber}/comments?per_page=100&page=${page}`,
      },
      issueCommentsResponse,
    );

    if (comments.body.some((comment) => comment.body?.includes(marker))) {
      return { escalated: true };
    }

    if (comments.body.length < 100) {
      break;
    }
  }

  const protectedPaths = input.evidence.protectedAreas
    .slice(0, 25)
    .map(
      (area) =>
        `- \`${escapeInlineCode(area.path)}\` — ${area.rules.join(", ")}`,
    );

  const body = [
    "## Eve auto-merge escalation",
    "",
    "Strict auto-merge did not pass. This pull request remains human-controlled and was not merged.",
    "",
    "### Blocking evidence",
    "",
    ...input.reasons.map((reason) => `- ${reason}`),
    ...(protectedPaths.length > 0
      ? ["", "### Protected areas", "", ...protectedPaths]
      : []),
    "",
    `Verified trigger: @${input.accountableLogin.replaceAll(/[^A-Za-z0-9-]/gu, "") || "github-sender"}.`,
    "Resolve the blocking evidence, obtain the required human review, and mention Eve to request a fresh head-SHA evaluation.",
    "",
    marker,
  ].join("\n");

  const recheck = await input.recheckGovernance();

  if (!recheck.allowed) {
    return { escalated: false, reason: recheck.reason };
  }

  await eveGithubRequest(
    {
      body: { body },
      installationId: input.installationId,
      method: "POST",
      path: `${repositoryRoot}/issues/${input.evidence.pullRequestNumber}/comments`,
    },
    ignoredResponse,
  );

  return { escalated: true };
}

export async function mergeEveStrictAutoMerge(input: {
  evidence: EveStrictAutoMergeEvidence;
  request: EveStrictAutoMergeInput;
}) {
  const path = `${root(input.request)}/pulls/${input.request.pullRequestNumber}/merge`;

  const response = await nullWhenGithubStatus(
    eveGithubRequest(
      {
        body: { merge_method: "merge", sha: input.evidence.headSha },
        installationId: input.request.installationId,
        method: "PUT",
        path,
      },
      mergeResponse,
    ),
    [405, 409, 422],
  );

  return response
    ? {
        merged: response.body.merged === true,
        message: response.body.message,
        resourceId: response.body.sha,
        resourceUrl: input.evidence.pullRequestUrl,
      }
    : { merged: false, message: "GitHub rejected the protected-branch merge." };
}
