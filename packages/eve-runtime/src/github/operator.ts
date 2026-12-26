import { z } from "zod";

import {
  eveGithubRequest as githubRequest,
  githubPathPart as pathPart,
  nullWhenGithubStatus,
} from "./client";
import { isString } from "../value-guards";

import type {
  EveGithubOperationOutcome,
  EveGithubOperatorInput,
  EveGithubOperatorRequest,
} from "@asym/api/eve/github-operator";
import type { EveGovernanceEvaluation } from "@asym/api/eve/governance";

type RecheckGovernance = () => Promise<EveGovernanceEvaluation>;

type GithubRequest = Parameters<typeof githubRequest>[0];

const ignoredResponse = z.unknown();

const issueResponse = z.object({
  created_at: z.unknown().optional(),
  pull_request: z.unknown().optional(),
});

const pullRequestLinkResponse = z.object({
  body: z.unknown().optional(),
  head: z.object({ ref: z.unknown().optional() }).nullish(),
});

const listedIssuesResponse = z.array(
  z.object({
    body: z.string().nullish(),
    html_url: z.string().optional(),
    number: z.number().optional(),
  }),
);

const createdResourceResponse = z.object({
  html_url: z.string().optional(),
  number: z.number(),
});

const listedPullRequestsResponse = z.array(
  createdResourceResponse.extend({
    base: z.object({ ref: z.string() }),
    merged_at: z.string().nullish(),
    state: z.enum(["open", "closed"]),
  }),
);

type ListedPullRequest = z.infer<typeof listedPullRequestsResponse>[number];

const refResponse = z.object({ object: z.object({ sha: z.string() }) });

const comparedFilesResponse = z.object({
  files: z.array(z.object({ filename: z.string().optional() })).optional(),
});

const COMMITS_PER_PAGE = 100;
const MAX_COMMIT_PAGES = 30;

const listedCommitsResponse = z.array(
  z.object({
    commit: z.object({ message: z.string() }),
    html_url: z.string().optional(),
    sha: z.string().min(1),
  }),
);

const commitTreeResponse = z.object({ tree: z.object({ sha: z.string() }) });

const treeResponse = z.object({ sha: z.string() });

const createdCommitResponse = z.object({
  html_url: z.string().optional(),
  sha: z.string(),
});

const workflowRunResponse = z.object({ run_attempt: z.number().optional() });

async function githubWrite<T>(
  recheckGovernance: RecheckGovernance,
  request: GithubRequest & { method: "PATCH" | "POST" },
  schema: z.ZodType<T>,
) {
  const recheck = await recheckGovernance();

  if (!recheck.allowed) {
    return { performed: false, reason: recheck.reason } as const;
  }

  const { body } = await githubRequest(request, schema);

  return { performed: true, body } as const;
}

async function verifyIssue(input: EveGithubOperatorInput, issueNumber: number) {
  const issue = await githubRequest(
    {
      installationId: input.installationId,
      method: "GET",
      path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/issues/${issueNumber}`,
    },
    issueResponse,
  );

  if (issue.body.pull_request !== undefined) {
    throw new Error(
      "Issue-first provenance requires a GitHub issue, not a pull request.",
    );
  }

  return issue.body;
}

async function verifyPullRequestIssue(
  input: EveGithubOperatorInput,
  issueNumber: number,
  pullRequestNumber: number,
) {
  const pullRequest = await githubRequest(
    {
      installationId: input.installationId,
      method: "GET",
      path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/pulls/${pullRequestNumber}`,
    },
    pullRequestLinkResponse,
  );

  const branch = pullRequest.body.head?.ref;
  const body = pullRequest.body.body;

  const issueLink = new RegExp(
    `(?:^|\\s)Closes\\s+#${issueNumber}(?=\\s|$|[.,:;!?])`,
    "iu",
  );

  if (
    !isString(branch) ||
    !branch.startsWith(`eve/issue-${issueNumber}-`) ||
    !isString(body) ||
    !issueLink.test(body)
  ) {
    throw new Error(
      `Pull request #${pullRequestNumber} does not belong to issue #${issueNumber}.`,
    );
  }
}

async function createIssue(
  input: EveGithubOperatorInput,
  request: Extract<EveGithubOperatorRequest, { operation: "create_issue" }>,
  recheckGovernance: RecheckGovernance,
): Promise<EveGithubOperationOutcome> {
  const marker = `<!-- eve:github-operation:create_issue:${input.runId} -->`;

  for (let page = 1; page <= 30; page += 1) {
    const existing = await githubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/issues?state=all&per_page=100&page=${page}`,
      },
      listedIssuesResponse,
    );

    const match = existing.body.find((issue) => issue.body?.includes(marker));

    if (match?.number !== undefined && match.number > 0) {
      return {
        performed: true,
        resourceId: String(match.number),
        resourceUrl: match.html_url,
      };
    }

    if (existing.body.length < 100) {
      break;
    }
  }

  const created = await githubWrite(
    recheckGovernance,
    {
      body: {
        title: request.title,
        body: `${request.body.trim()}\n\n${marker}`,
        labels: request.labels ?? [],
      },
      installationId: input.installationId,
      method: "POST",
      path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/issues`,
    },
    createdResourceResponse,
  );

  if (!created.performed) {
    return created;
  }

  return {
    performed: true,
    resourceId: String(created.body.number),
    resourceUrl: created.body.html_url,
  };
}

async function createBranch(
  input: EveGithubOperatorInput,
  request: Extract<EveGithubOperatorRequest, { operation: "create_branch" }>,
  recheckGovernance: RecheckGovernance,
): Promise<EveGithubOperationOutcome> {
  await verifyIssue(input, request.issueNumber);
  const root = `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/git/ref/heads`;

  const existing = await nullWhenGithubStatus(
    githubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${root}/${pathPart(request.branch)}`,
      },
      refResponse,
    ),
    [404],
  );

  if (existing) {
    return { performed: true, resourceId: request.branch };
  }

  const base = await githubRequest(
    {
      installationId: input.installationId,
      method: "GET",
      path: `${root}/${pathPart(request.baseBranch)}`,
    },
    refResponse,
  );

  const written = await githubWrite(
    recheckGovernance,
    {
      body: { ref: `refs/heads/${request.branch}`, sha: base.body.object.sha },
      installationId: input.installationId,
      method: "POST",
      path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/git/refs`,
    },
    ignoredResponse,
  );

  if (!written.performed) {
    return written;
  }

  return { performed: true, resourceId: request.branch };
}

async function* pullRequestsOnHead(
  input: EveGithubOperatorInput,
  pullsPath: string,
  branch: string,
) {
  const head = pathPart(`${input.owner}:${branch}`);
  const perPage = 100;
  const maxPages = 30;

  for (let page = 1; page <= maxPages; page += 1) {
    const { body } = await githubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `${pullsPath}?state=all&head=${head}&per_page=${perPage}&page=${page}`,
      },
      listedPullRequestsResponse,
    );

    yield* body;

    if (body.length < perPage) {
      return;
    }
  }

  throw new Error(
    `Eve could not check the full pull request history for ${branch}.`,
  );
}

async function openPullRequest(
  input: EveGithubOperatorInput,
  request: Extract<
    EveGithubOperatorRequest,
    { operation: "open_pull_request" }
  >,
  recheckGovernance: RecheckGovernance,
): Promise<EveGithubOperationOutcome> {
  await verifyIssue(input, request.issueNumber);
  const pullsPath = `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/pulls`;

  if (request.changedPaths) {
    const compared = await githubRequest(
      {
        installationId: input.installationId,
        method: "GET",
        path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/compare/${pathPart(request.baseBranch)}...${pathPart(request.branch)}`,
      },
      comparedFilesResponse,
    );

    const observed = (compared.body.files ?? [])
      .flatMap((file) => (file.filename ? [file.filename] : []))
      .sort();

    const declared = [...new Set(request.changedPaths)].sort();

    if (JSON.stringify(observed) !== JSON.stringify(declared)) {
      throw new Error("The declared pull-request paths do not match GitHub.");
    }
  }

  let closedToBase: ListedPullRequest | undefined;
  let openToOtherBase: ListedPullRequest | undefined;

  for await (const pullRequest of pullRequestsOnHead(
    input,
    pullsPath,
    request.branch,
  )) {
    const toRequestedBase = pullRequest.base.ref === request.baseBranch;

    if (toRequestedBase && pullRequest.state === "open") {
      return {
        performed: true,
        resourceId: String(pullRequest.number),
        resourceUrl: pullRequest.html_url,
      };
    }

    if (toRequestedBase) {
      closedToBase ??= pullRequest;
    } else if (pullRequest.state === "open") {
      openToOtherBase ??= pullRequest;
    }
  }

  if (closedToBase !== undefined) {
    const outcome = closedToBase.merged_at ? "merged" : "closed";

    throw new Error(
      `Pull request #${closedToBase.number} on ${request.branch} is ${outcome}. Eve does not reopen or replace a closed pull request.`,
    );
  }

  if (openToOtherBase !== undefined) {
    throw new Error(
      `Pull request #${openToOtherBase.number} on ${request.branch} targets ${openToOtherBase.base.ref}, not ${request.baseBranch}. Eve does not reuse or retarget it.`,
    );
  }

  const created = await githubWrite(
    recheckGovernance,
    {
      body: {
        base: request.baseBranch,
        body: `${request.body.trim()}\n\n<!-- eve:github-operation:open_pull_request:${input.runId} -->`,
        draft: false,
        head: request.branch,
        title: request.title,
      },
      installationId: input.installationId,
      method: "POST",
      path: pullsPath,
    },
    createdResourceResponse,
  );

  if (!created.performed) {
    return created;
  }

  return {
    performed: true,
    resourceId: String(created.body.number),
    resourceUrl: created.body.html_url,
  };
}

async function findSafeFixCommit(
  installationId: number,
  commitsPath: string,
  marker: string,
) {
  for (let page = 1; page <= MAX_COMMIT_PAGES; page += 1) {
    const commits = await githubRequest(
      {
        installationId,
        method: "GET",
        path: `${commitsPath}&per_page=${COMMITS_PER_PAGE}&page=${page}`,
      },
      listedCommitsResponse,
    );

    const match = commits.body.find(({ commit }) =>
      commit.message.includes(marker),
    );

    if (match || commits.body.length < COMMITS_PER_PAGE) {
      return match;
    }
  }

  throw new Error(
    "Cannot verify safe-fix history within the commit page limit.",
  );
}

async function pushSafeFix(
  input: EveGithubOperatorInput,
  request: Extract<EveGithubOperatorRequest, { operation: "push_safe_fix" }>,
  recheckGovernance: RecheckGovernance,
): Promise<EveGithubOperationOutcome> {
  const issue = await verifyIssue(input, request.issueNumber);
  const createdAt = z.iso.datetime().parse(issue.created_at);

  const since = new Date(Date.parse(createdAt) - 1000)
    .toISOString()
    .replace(".000Z", "Z");

  const root = `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}`;
  const refPath = `${root}/git/ref/heads/${pathPart(request.branch)}`;

  const ref = await githubRequest(
    {
      installationId: input.installationId,
      method: "GET",
      path: refPath,
    },
    refResponse,
  );

  const marker = `eve-operation:push_safe_fix:${input.runId}`;

  const prior = await findSafeFixCommit(
    input.installationId,
    `${root}/commits?sha=${pathPart(ref.body.object.sha)}&since=${pathPart(since)}`,
    marker,
  );

  if (prior) {
    return {
      performed: true,
      resourceId: prior.sha,
      resourceUrl: prior.html_url,
    };
  }

  const commit = await githubRequest(
    {
      installationId: input.installationId,
      method: "GET",
      path: `${root}/git/commits/${ref.body.object.sha}`,
    },
    commitTreeResponse,
  );

  const tree = await githubWrite(
    recheckGovernance,
    {
      body: {
        base_tree: commit.body.tree.sha,
        tree: request.changedFiles.map((file) => ({
          content: file.status === "deleted" ? undefined : file.content,
          mode: "100644",
          path: file.path,
          sha: file.status === "deleted" ? null : undefined,
          type: "blob",
        })),
      },
      installationId: input.installationId,
      method: "POST",
      path: `${root}/git/trees`,
    },
    treeResponse,
  );

  if (!tree.performed) {
    return tree;
  }

  const nextCommit = await githubWrite(
    recheckGovernance,
    {
      body: {
        message: `${request.commitMessage}\n\n${marker}`,
        parents: [ref.body.object.sha],
        tree: tree.body.sha,
      },
      installationId: input.installationId,
      method: "POST",
      path: `${root}/git/commits`,
    },
    createdCommitResponse,
  );

  if (!nextCommit.performed) {
    return nextCommit;
  }

  const written = await githubWrite(
    recheckGovernance,
    {
      body: { force: false, sha: nextCommit.body.sha },
      installationId: input.installationId,
      method: "PATCH",
      path: refPath,
    },
    ignoredResponse,
  );

  if (!written.performed) {
    return written;
  }

  return {
    performed: true,
    resourceId: nextCommit.body.sha,
    resourceUrl: nextCommit.body.html_url,
  };
}

export async function performEveGithubOperation(
  input: EveGithubOperatorInput,
  recheckGovernance: RecheckGovernance,
): Promise<EveGithubOperationOutcome> {
  const request = input.request;

  switch (request.operation) {
    case "create_issue": {
      return await createIssue(input, request, recheckGovernance);
    }

    case "create_branch": {
      return await createBranch(input, request, recheckGovernance);
    }

    case "open_pull_request": {
      return await openPullRequest(input, request, recheckGovernance);
    }

    case "add_labels": {
      await verifyIssue(input, request.issueNumber);

      const written = await githubWrite(
        recheckGovernance,
        {
          body: { labels: request.labels },
          installationId: input.installationId,
          method: "POST",
          path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/issues/${request.targetNumber}/labels`,
        },
        ignoredResponse,
      );

      if (!written.performed) {
        return written;
      }

      return { performed: true, resourceId: String(request.targetNumber) };
    }

    case "rerun_failed_workflow": {
      await verifyIssue(input, request.issueNumber);

      const workflow = await githubRequest(
        {
          installationId: input.installationId,
          method: "GET",
          path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/actions/runs/${request.workflowRunId}`,
        },
        workflowRunResponse,
      );

      if (workflow.body.run_attempt !== request.expectedRunAttempt) {
        return { performed: true, resourceId: String(request.workflowRunId) };
      }

      const written = await githubWrite(
        recheckGovernance,
        {
          installationId: input.installationId,
          method: "POST",
          path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/actions/runs/${request.workflowRunId}/rerun-failed-jobs`,
        },
        ignoredResponse,
      );

      if (!written.performed) {
        return written;
      }

      return { performed: true, resourceId: String(request.workflowRunId) };
    }

    case "update_pull_request": {
      await verifyIssue(input, request.issueNumber);
      await verifyPullRequestIssue(
        input,
        request.issueNumber,
        request.pullRequestNumber,
      );

      const written = await githubWrite(
        recheckGovernance,
        {
          body: { state: request.state },
          installationId: input.installationId,
          method: "PATCH",
          path: `/repos/${pathPart(input.owner)}/${pathPart(input.repo)}/pulls/${request.pullRequestNumber}`,
        },
        ignoredResponse,
      );

      if (!written.performed) {
        return written;
      }

      return { performed: true, resourceId: String(request.pullRequestNumber) };
    }

    case "push_safe_fix": {
      return await pushSafeFix(input, request, recheckGovernance);
    }

    default: {
      throw new Error("Unsupported GitHub operator operation.");
    }
  }
}
