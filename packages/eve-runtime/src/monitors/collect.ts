import { detectEveGithubProtectedAreas } from "@asym/api/eve/github-review";
import { z } from "zod";

import { EveGithubRequestError } from "../github/client";
import { isNumber } from "../value-guards";
import { IncompleteMonitorReadError, monitorGithubPages } from "./pages";

import type { GithubJsonValue } from "../value-guards";
import type {
  EveEngineeringFindingSeverity,
  EveEngineeringMonitorConfig,
  EveEngineeringMonitorEvidence,
} from "@asym/api/eve/engineering-monitors";

export type EveMonitorGithubReader = (path: string) => Promise<GithubJsonValue>;

const failedConclusion = z.enum([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
]);

const workflowRunsResponse = z.object({
  workflow_runs: z
    .array(
      z.object({
        conclusion: z.string().nullish(),
        head_sha: z.string().nullish(),
        html_url: z.string().nullish(),
        id: z.number().nullish(),
        name: z.string().nullish(),
        updated_at: z.string().nullish(),
      }),
    )
    .nullish(),
});

const headCommit = z.object({ sha: z.string().nullish() }).nullish();

const stalePullRequestsResponse = z.array(
  z.object({
    draft: z.boolean().nullish(),
    head: headCommit,
    html_url: z.string().nullish(),
    labels: z.array(z.object({ name: z.string().nullish() })).nullish(),
    number: z.number().nullish(),
    updated_at: z.string().nullish(),
  }),
);

const dependabotAlertsResponse = z.array(
  z.object({
    created_at: z.string().nullish(),
    dependency: z
      .object({
        package: z.object({ name: z.string().nullish() }).nullish(),
        scope: z.string().nullish(),
      })
      .nullish(),
    html_url: z.string().nullish(),
    number: z.number().nullish(),
    security_advisory: z
      .object({
        ghsa_id: z.string().nullish(),
        severity: z.string().nullish(),
      })
      .nullish(),
  }),
);

const codeScanningAlertsResponse = z.array(
  z.object({
    created_at: z.string().nullish(),
    html_url: z.string().nullish(),
    most_recent_instance: z.object({ ref: z.string().nullish() }).nullish(),
    number: z.number().nullish(),
    rule: z
      .object({
        security_severity_level: z.string().nullish(),
        tags: z.array(z.string()).nullish(),
      })
      .nullish(),
  }),
);

const protectedPullRequestsResponse = z.array(
  z.object({
    base: headCommit,
    head: headCommit,
    html_url: z.string().nullish(),
    number: z.number().nullish(),
    requested_reviewers: z.array(z.unknown()).nullish(),
  }),
);

const changedFile = z.object({ filename: z.string().min(1) });

const changedFilesResponse = z.array(
  changedFile.extend({
    contents_url: z.string().nullish(),
    status: z.string().min(1),
  }),
);

const comparisonResponse = z.object({ files: z.array(changedFile) });

const pullRequestRevision = z.object({
  changed_files: z.number().int().nonnegative(),
  head: z.object({ sha: z.string() }),
});

const rateLimitResponse = z.object({
  resources: z
    .record(
      z.string(),
      z
        .object({
          limit: z.number().optional(),
          remaining: z.number().optional(),
          reset: z.number().optional(),
        })
        .nullish(),
    )
    .optional(),
});

function isPositive(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && value > 0;
}

function limit(config: EveEngineeringMonitorConfig): number {
  const value = config.threshold.maxItems;

  return isNumber(value) && Number.isSafeInteger(value)
    ? Math.min(Math.max(value, 1), 100)
    : 25;
}

function safeSeverity(
  value: string | null | undefined,
): EveEngineeringFindingSeverity {
  return value === "critical" ||
    value === "high" ||
    value === "medium" ||
    value === "low"
    ? value
    : "medium";
}

async function collectCiFailures(
  config: EveEngineeringMonitorConfig,
  github: EveMonitorGithubReader,
): Promise<EveEngineeringMonitorEvidence[]> {
  const response = workflowRunsResponse.parse(
    await github(
      `/repos/Asymmetric-al/core/actions/runs?status=completed&per_page=${limit(config)}`,
    ),
  );

  return (response.workflow_runs ?? []).flatMap((run) => {
    const conclusion = failedConclusion.safeParse(run.conclusion);

    if (
      !isPositive(run.id) ||
      !run.head_sha ||
      !run.html_url ||
      !run.updated_at ||
      !run.name ||
      !conclusion.success
    ) {
      return [];
    }

    return [
      {
        type: "ci_failure",
        checkId: String(run.id),
        conclusion: conclusion.data,
        observedAt: run.updated_at,
        repository: "Asymmetric-al/core",
        safeUrl: run.html_url,
        targetId: `workflow-run:${run.id}`,
        targetRevision: run.head_sha,
        workflowName: run.name,
      } satisfies EveEngineeringMonitorEvidence,
    ];
  });
}

async function collectStalePullRequests(
  config: EveEngineeringMonitorConfig,
  github: EveMonitorGithubReader,
  now: Date,
): Promise<EveEngineeringMonitorEvidence[]> {
  const pulls = stalePullRequestsResponse.parse(
    await github(
      `/repos/Asymmetric-al/core/pulls?state=open&per_page=${limit(config)}`,
    ),
  );

  const configured = config.threshold.ageSeconds;

  const thresholdSeconds =
    isNumber(configured) && configured >= 3600 ? configured : 604_800;

  return pulls.flatMap((pull) => {
    if (
      !isPositive(pull.number) ||
      !pull.head?.sha ||
      !pull.html_url ||
      !pull.updated_at ||
      now.getTime() - Date.parse(pull.updated_at) < thresholdSeconds * 1000
    ) {
      return [];
    }

    const labels = (pull.labels ?? []).flatMap((label) =>
      label.name ? [label.name.toLowerCase()] : [],
    );

    return [
      {
        type: "stale_pull_request",
        blocked: labels.some((label) =>
          /blocked|on-hold|waiting|do-not-merge/u.test(label),
        ),
        draft: pull.draft === true,
        lastActivityAt: pull.updated_at,
        observedAt: now.toISOString(),
        pullRequestNumber: pull.number,
        repository: "Asymmetric-al/core",
        safeUrl: pull.html_url,
        targetId: `pull-request:${pull.number}`,
        targetRevision: pull.head.sha,
        thresholdSeconds,
      } satisfies EveEngineeringMonitorEvidence,
    ];
  });
}

async function collectFailingEvals(
  config: EveEngineeringMonitorConfig,
  github: EveMonitorGithubReader,
): Promise<EveEngineeringMonitorEvidence[]> {
  const failures = await collectCiFailures(config, github);

  return failures.flatMap((failure) => {
    if (
      failure.type !== "ci_failure" ||
      !/\b(eval|evaluation|eve runtime)\b/iu.test(failure.workflowName)
    ) {
      return [];
    }

    return [
      {
        type: "failing_eval",
        caseId: failure.checkId,
        deterministicStatus: "failed",
        judgeStatus: "not_used",
        observedAt: failure.observedAt,
        repository: failure.repository,
        safeUrl: failure.safeUrl,
        suite: failure.workflowName,
        targetId: `eval-run:${failure.checkId}`,
        targetRevision: failure.targetRevision,
      } satisfies EveEngineeringMonitorEvidence,
    ];
  });
}

async function collectSecurityAlerts(
  config: EveEngineeringMonitorConfig,
  github: EveMonitorGithubReader,
  now: Date,
): Promise<EveEngineeringMonitorEvidence[]> {
  const [dependabotBody, codeScanningBody] = await Promise.all([
    github(
      `/repos/Asymmetric-al/core/dependabot/alerts?state=open&per_page=${limit(config)}`,
    ),
    github(
      `/repos/Asymmetric-al/core/code-scanning/alerts?state=open&per_page=${limit(config)}`,
    ),
  ]);

  const dependabot = dependabotAlertsResponse.parse(dependabotBody);
  const codeScanning = codeScanningAlertsResponse.parse(codeScanningBody);

  const dependencyEvidence = dependabot.flatMap((alert) => {
    const advisory = alert.security_advisory;

    if (
      !isPositive(alert.number) ||
      !alert.created_at ||
      !alert.html_url ||
      !advisory?.ghsa_id ||
      !alert.dependency?.package?.name
    ) {
      return [];
    }

    return [
      {
        type: "dependency_security_alert",
        advisoryId: advisory.ghsa_id,
        advisorySeverity: safeSeverity(advisory.severity),
        affectedScope: `${alert.dependency.package.name}:${alert.dependency.scope ?? "runtime"}`,
        alertSource: "dependabot",
        observedAt: now.toISOString(),
        repository: "Asymmetric-al/core",
        safeUrl: alert.html_url,
        targetId: `dependabot-alert:${alert.number}`,
        targetRevision: advisory.ghsa_id,
      } satisfies EveEngineeringMonitorEvidence,
    ];
  });

  const scanningEvidence = codeScanning.flatMap((alert) => {
    const severity = alert.rule?.security_severity_level;

    if (
      !isPositive(alert.number) ||
      !alert.created_at ||
      !alert.html_url ||
      !severity
    ) {
      return [];
    }

    return [
      {
        type: "dependency_security_alert",
        advisoryId: `code-scanning:${alert.number}`,
        advisorySeverity: safeSeverity(severity),
        affectedScope:
          (alert.rule?.tags ?? []).slice(0, 5).join(",") || "repository",
        alertSource: "code_scanning",
        observedAt: now.toISOString(),
        repository: "Asymmetric-al/core",
        safeUrl: alert.html_url,
        targetId: `code-scanning-alert:${alert.number}`,
        targetRevision: alert.most_recent_instance?.ref ?? "repository",
      } satisfies EveEngineeringMonitorEvidence,
    ];
  });

  return [...dependencyEvidence, ...scanningEvidence];
}

async function verifyComparedFiles(
  github: EveMonitorGithubReader,
  baseSha: string | null | undefined,
  headSha: string,
  filenames: Set<string>,
) {
  if (!baseSha) {
    throw new IncompleteMonitorReadError(
      "Engineering monitor PR base is missing.",
    );
  }

  const range = `${encodeURIComponent(baseSha)}...${encodeURIComponent(headSha)}`;

  const comparison = comparisonResponse.parse(
    await github(`/repos/Asymmetric-al/core/compare/${range}?per_page=1`),
  );

  const compared = new Set(comparison.files.map((file) => file.filename));

  if (
    compared.size !== filenames.size ||
    ![...filenames].every((name) => compared.has(name))
  ) {
    throw new IncompleteMonitorReadError(
      "Engineering monitor PR comparison is stale or incomplete.",
    );
  }
}

async function readPullRequestProtectedAreas(
  github: EveMonitorGithubReader,
  number: number,
  headSha: string,
  baseSha: string | null | undefined,
) {
  const path = `/repos/Asymmetric-al/core/pulls/${number}`;
  const filenames = new Set<string>();
  let pages = 0;
  let hasDeletionOnlyPage = false;

  for await (const files of monitorGithubPages(`${path}/files`, async (url) =>
    changedFilesResponse.parse(await github(url)),
  )) {
    pages += 1;

    let hasHeadReference = false;

    for (const file of files) {
      filenames.add(file.filename);

      if (file.status === "removed") {
        continue;
      }

      const ref = URL.parse(file.contents_url ?? "")?.searchParams.get("ref");

      if (ref !== headSha) {
        throw new IncompleteMonitorReadError(
          "Engineering monitor file page is stale or incomplete.",
        );
      }

      hasHeadReference = true;
    }

    if (files.length > 0 && !hasHeadReference) {
      hasDeletionOnlyPage = true;
    }
  }

  const protectedAreas = detectEveGithubProtectedAreas([...filenames]);

  if (hasDeletionOnlyPage && protectedAreas.length > 0) {
    await verifyComparedFiles(github, baseSha, headSha, filenames);
  }

  if (pages > 1 || protectedAreas.length > 0) {
    const current = pullRequestRevision.parse(await github(path));

    if (
      current.head.sha !== headSha ||
      current.changed_files !== filenames.size
    ) {
      throw new IncompleteMonitorReadError(
        "Engineering monitor PR file list is stale or incomplete.",
      );
    }
  }

  return protectedAreas;
}

async function collectProtectedPullRequests(
  config: EveEngineeringMonitorConfig,
  github: EveMonitorGithubReader,
  now: Date,
  onIncompletePullRequest?: (number: number) => void,
): Promise<EveEngineeringMonitorEvidence[]> {
  const pulls = protectedPullRequestsResponse.parse(
    await github(
      `/repos/Asymmetric-al/core/pulls?state=open&per_page=${limit(config)}`,
    ),
  );

  const findings: EveEngineeringMonitorEvidence[] = [];

  for (const pull of pulls) {
    if (!isPositive(pull.number) || !pull.head?.sha || !pull.html_url) {
      continue;
    }

    let protectedAreas: ReturnType<typeof detectEveGithubProtectedAreas>;

    try {
      protectedAreas = await readPullRequestProtectedAreas(
        github,
        pull.number,
        pull.head.sha,
        pull.base?.sha,
      );
    } catch (error) {
      if (
        !onIncompletePullRequest ||
        !(
          error instanceof IncompleteMonitorReadError ||
          error instanceof z.ZodError ||
          (error instanceof EveGithubRequestError && error.resourceUnavailable)
        )
      ) {
        throw error;
      }

      onIncompletePullRequest(pull.number);
      continue;
    }

    if (protectedAreas.length === 0) {
      continue;
    }

    findings.push({
      type: "protected_area_pull_request",
      matchedRules: [...new Set(protectedAreas.flatMap((area) => area.rules))],
      observedAt: now.toISOString(),
      pullRequestNumber: pull.number,
      repository: "Asymmetric-al/core",
      reviewState:
        (pull.requested_reviewers?.length ?? 0) > 0
          ? "review_requested"
          : "unreviewed",
      safeUrl: pull.html_url,
      targetId: `pull-request:${pull.number}`,
      targetRevision: pull.head.sha,
    });
  }

  return findings;
}

async function collectRateLimit(
  config: EveEngineeringMonitorConfig,
  github: EveMonitorGithubReader,
  now: Date,
): Promise<EveEngineeringMonitorEvidence[]> {
  const response = rateLimitResponse.parse(await github("/rate_limit"));

  const configured = config.threshold.remainingPercent;
  const threshold = isNumber(configured) ? configured : 10;

  return Object.entries(response.resources ?? {}).flatMap(([scope, value]) => {
    const total = value?.limit;
    const remaining = value?.remaining;
    const reset = value?.reset;

    if (
      !isPositive(total) ||
      remaining === undefined ||
      !isPositive(reset) ||
      (remaining / total) * 100 > threshold
    ) {
      return [];
    }

    return [
      {
        type: "budget_rate_limit",
        observedAt: now.toISOString(),
        remaining,
        repository: "Asymmetric-al/core",
        resetAt: new Date(reset * 1000).toISOString(),
        safeUrl: "https://github.com/settings/apps",
        scope,
        status: remaining === 0 ? "exhausted" : "near_limit",
        targetId: `github-rate-limit:${scope}`,
        targetRevision: String(reset),
        total,
      } satisfies EveEngineeringMonitorEvidence,
    ];
  });
}

export async function collectEveEngineeringMonitorEvidence(input: {
  config: EveEngineeringMonitorConfig;
  github: EveMonitorGithubReader;
  now: Date;
  onIncompletePullRequest?: (number: number) => void;
}): Promise<EveEngineeringMonitorEvidence[]> {
  switch (input.config.type) {
    case "ci_failure": {
      return await collectCiFailures(input.config, input.github);
    }

    case "stale_pull_request": {
      return await collectStalePullRequests(
        input.config,
        input.github,
        input.now,
      );
    }

    case "failing_eval": {
      return await collectFailingEvals(input.config, input.github);
    }

    case "dependency_security_alert": {
      return await collectSecurityAlerts(input.config, input.github, input.now);
    }

    case "protected_area_pull_request": {
      return await collectProtectedPullRequests(
        input.config,
        input.github,
        input.now,
        input.onIncompletePullRequest,
      );
    }

    case "budget_rate_limit": {
      return await collectRateLimit(input.config, input.github, input.now);
    }

    default: {
      throw new Error("Unsupported engineering monitor type.");
    }
  }
}
