import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  formatDeploymentDisciplineReport,
  validateGitHubBranchProtection,
  validateLocalVercelConfig,
  validateVercelProjectSettings,
} from "../../../scripts/verify/deployment-discipline.mjs";
import { REQUIRED_CHECKS } from "../helpers/required-ci-checks";

const deploymentChecks = z
  .array(z.object({ ok: z.boolean(), label: z.string() }))
  .min(1);

function failedLabels(checks: unknown) {
  return deploymentChecks
    .parse(checks)
    .filter((item) => !item.ok)
    .map((item) => item.label);
}

const project = {
  key: "admin",
  project: "admin",
  vercelConfigPath: "apps/admin/vercel.json",
};

const projects = [
  {
    key: "admin",
    project: "admin",
    vercelConfigPath: "apps/admin/vercel.json",
  },
  {
    key: "donor",
    project: "donor",
    vercelConfigPath: "apps/donor/vercel.json",
  },
  {
    key: "missionary",
    project: "missionary",
    vercelConfigPath: "apps/missionary/vercel.json",
  },
];

const localConfig = {
  ignoreCommand: "node ../../scripts/vercel/should-ignore-build.mjs admin",
  git: {
    deploymentEnabled: {
      "*": false,
      develop: false,
      production: false,
      main: false,
    },
  },
};

const branchProtection = {
  allow_force_pushes: { enabled: true },
  required_status_checks: {
    strict: true,
    contexts: ["ci-gate", "integration-gate", "e2e-gate"],
  },
  required_pull_request_reviews: {
    required_approving_review_count: 1,
  },
};

const developBranchProtection = {
  ...branchProtection,
  required_status_checks: {
    strict: true,
    contexts: ["ci-gate", "integration-gate"],
  },
};

const branchProtectionRule = {
  allowsForcePushes: false,
  requiresDeployments: false,
  requiredDeploymentEnvironments: [],
};

const developContexts = Object.values(REQUIRED_CHECKS).flat();

const queueRule = {
  type: "merge_queue",
  parameters: {
    merge_method: "MERGE",
    max_entries_to_build: 3,
    min_entries_to_merge: 1,
    max_entries_to_merge: 5,
    min_entries_to_merge_wait_minutes: 1,
    grouping_strategy: "ALLGREEN",
    check_response_timeout_minutes: 120,
  },
};

const repo = "Asymmetric-al/core";

const activeQueue = {
  ...queueRule,
  ruleset_id: 29_991_479,
  ruleset_source: repo,
  ruleset_source_type: "Repository",
};

const ruleset = {
  id: 29_991_479,
  target: "branch",
  source_type: "Repository",
  source: repo,
  enforcement: "active",
  bypass_actors: [],
  conditions: { ref_name: { include: ["refs/heads/develop"], exclude: [] } },
  rules: [queueRule],
};

const queue = { repo, activeRules: [activeQueue], ruleset };

const queuedStatus = {
  strict: false,
  checks: developContexts.map((context) => ({ context, app_id: 15_368 })),
};

const queuedDevelop = {
  branch: "develop",
  branchRule: branchProtectionRule,
  protection: {
    allow_force_pushes: { enabled: false },
    required_pull_request_reviews: { required_approving_review_count: 0 },
    required_status_checks: queuedStatus,
  },
  requiredApprovingReviewCount: 0,
  requiredContexts: developContexts,
  queue,
};

const vercelSettings = {
  link: {
    productionBranch: "production",
  },
  previewDeploymentsDisabled: true,
  autoAssignCustomDomains: false,
  enableAffectedProjectsDeployments: true,
  resourceConfig: {
    buildQueue: {
      configuration: "WAIT_FOR_NAMESPACE_QUEUE",
    },
  },
};

describe("deployment discipline verifier", () => {
  it("accepts the enforced all-green develop queue in place of strict checks", () => {
    expect(failedLabels(validateGitHubBranchProtection(queuedDevelop))).toEqual(
      [],
    );
  });

  it.each([
    ["missing queue proof", {}],
    ["no active queue", { ...queue, activeRules: [] }],
    ["ambiguous queues", { ...queue, activeRules: [activeQueue, activeQueue] }],
    [
      "additional ruleset checks",
      {
        ...queue,
        activeRules: [
          activeQueue,
          {
            type: "required_status_checks",
            parameters: { required_status_checks: [{ context: "other-job" }] },
          },
        ],
      },
    ],
    ["another repository", { ...queue, repo: "elsewhere/core" }],
    [
      "only the last entry must pass",
      {
        ...queue,
        activeRules: [
          {
            ...activeQueue,
            parameters: {
              ...queueRule.parameters,
              grouping_strategy: "HEADGREEN",
            },
          },
        ],
      },
    ],
    ["different ruleset", { ...queue, ruleset: { ...ruleset, id: 15 } }],
    ["missing ruleset", { ...queue, ruleset: null }],
    [
      "evaluation only",
      { ...queue, ruleset: { ...ruleset, enforcement: "evaluate" } },
    ],
    [
      "unreadable bypass list",
      { ...queue, ruleset: { ...ruleset, bypass_actors: undefined } },
    ],
    [
      "bypass actor",
      {
        ...queue,
        ruleset: {
          ...ruleset,
          bypass_actors: [{ actor_type: "RepositoryRole" }],
        },
      },
    ],
    ["removed queue", { ...queue, ruleset: { ...ruleset, rules: [] } }],
    [
      "branch target missing",
      { ...queue, ruleset: { ...ruleset, conditions: {} } },
    ],
  ])("blocks non-strict develop with %s", (_, evidence) => {
    const checks = validateGitHubBranchProtection({
      ...queuedDevelop,
      queue: evidence,
    });

    expect(failedLabels(checks)).toEqual([
      "develop requires up-to-date status checks",
    ]);
  });

  it.each([
    ["unknown strict setting", { ...queuedStatus, strict: undefined }],
    ["context names only", { strict: false, contexts: developContexts }],
    [
      "extra required job",
      {
        ...queuedStatus,
        checks: [...queuedStatus.checks, { app_id: 15_368, context: "extra" }],
      },
    ],
    [
      "a missing job",
      {
        ...queuedStatus,
        checks: queuedStatus.checks.filter(
          ({ context }) => context !== "local-supabase-auth-mail-b",
        ),
      },
    ],
    [
      "invalid job data",
      { ...queuedStatus, checks: [...queuedStatus.checks.slice(1), null] },
    ],
    [
      "another app",
      {
        ...queuedStatus,
        checks: queuedStatus.checks.map((check) => ({ ...check, app_id: 1 })),
      },
    ],
  ])("rejects queue proof with %s", (_, status) => {
    const checks = validateGitHubBranchProtection({
      ...queuedDevelop,
      protection: {
        ...queuedDevelop.protection,
        required_status_checks: status,
      },
    });

    expect(failedLabels(checks)).toContain(
      "develop requires up-to-date status checks",
    );
  });

  it("never substitutes a develop queue for strict production checks", () => {
    const checks = validateGitHubBranchProtection({
      ...queuedDevelop,
      branch: "production",
    });

    expect(failedLabels(checks)).toEqual([
      "production requires up-to-date status checks",
    ]);
  });

  it("checks force pushes and reviews even with a valid queue", () => {
    const checks = validateGitHubBranchProtection({
      ...queuedDevelop,
      branchRule: { ...branchProtectionRule, allowsForcePushes: true },
      protection: {
        ...queuedDevelop.protection,
        required_pull_request_reviews: null,
      },
    });

    expect(failedLabels(checks)).toEqual([
      "develop force pushes disabled",
      "develop requires 0 approving reviews",
    ]);
  });

  it("keeps the required production E2E gate bounded for CI spend control", () => {
    const workflow = readFileSync(
      ".github/workflows/ci-integration.yml",
      "utf-8",
    );

    const packageJson = z
      .object({
        scripts: z.object({
          "test:e2e:smoke": z.string(),
          "test:e2e:production-gate": z.string(),
          "test:e2e:cms": z.string(),
        }),
      })
      .parse(JSON.parse(readFileSync("package.json", "utf-8")));

    expect(workflow).toContain("test-e2e-smoke:");
    expect(workflow).toContain("e2e-smoke-gate:");
    expect(workflow).toContain("run: bun run test:e2e:smoke");
    expect(workflow).toContain("run: bun run test:e2e:production-gate");
    expect(workflow).not.toContain("run: bun run test:e2e --project=chromium");
    // D-18 / #2874 item 36: normal runs take 24-29m; bound the job at 45 minutes and keep step caps.
    const testE2eStart = workflow.indexOf("\n  test-e2e:\n");
    expect(testE2eStart).toBeGreaterThanOrEqual(0);

    const nextJobOffset = workflow
      .slice(testE2eStart + "\n  test-e2e:\n".length)
      .search(/\n {2}[a-z0-9-]+:\n/);

    const testE2eBlock =
      nextJobOffset === -1
        ? workflow.slice(testE2eStart)
        : workflow.slice(
            testE2eStart,
            testE2eStart + "\n  test-e2e:\n".length + nextJobOffset,
          );

    expect(testE2eBlock).toMatch(/^ {4}timeout-minutes: 45$/m);
    expect(workflow).toContain("timeout-minutes: 25");
    expect(workflow).toContain("timeout-minutes: 10");

    const smoke = packageJson.scripts["test:e2e:smoke"].split(/\s+/);

    const extended =
      packageJson.scripts["test:e2e:production-gate"].split(/\s+/);

    expect(smoke).toEqual(
      expect.arrayContaining([
        "tests/e2e/usability-smoke.spec.ts",
        "tests/e2e/donate.spec.ts",
        "tests/e2e/support-hub.smoke.spec.ts",
      ]),
    );
    expect(
      extended.filter((arg) => arg.endsWith(".spec.ts") && smoke.includes(arg)),
    ).toEqual([]);
    expect(packageJson.scripts["test:e2e:cms"]).toContain("@cms-local");
  });

  it("accepts the source-controlled app Vercel configs", () => {
    for (const appProject of projects) {
      const config: unknown = JSON.parse(
        readFileSync(appProject.vercelConfigPath, "utf-8"),
      );

      const checks = validateLocalVercelConfig({
        project: appProject,
        config,
      });

      expect(failedLabels(checks)).toEqual([]);
    }
  });

  it("accepts local Vercel config with ignored builds and no Git deployments at all", () => {
    const checks = validateLocalVercelConfig({ project, config: localConfig });

    expect(checks).toEqual(
      expect.arrayContaining([expect.objectContaining({ ok: true })]),
    );
    expect(failedLabels(checks)).toEqual([]);
  });

  it("detects a production branch that Git still deploys outside the release job", () => {
    const checks = validateLocalVercelConfig({
      project,
      config: {
        ...localConfig,
        git: {
          deploymentEnabled: {
            ...localConfig.git.deploymentEnabled,
            production: true,
          },
        },
      },
    });

    expect(failedLabels(checks)).toEqual(
      expect.arrayContaining([
        "admin disables production Git deployments (the release job deploys)",
      ]),
    );
  });

  it("requires staged production deployments, so the release job promotes after its health check", () => {
    const checks = validateVercelProjectSettings({
      project,
      settings: { ...vercelSettings, autoAssignCustomDomains: true },
    });

    expect(failedLabels(checks)).toEqual([
      "admin production deployments are staged (custom domains not auto-assigned)",
    ]);
  });

  it("detects bad local Vercel gates", () => {
    const checks = validateLocalVercelConfig({
      project,
      config: {
        ignoreCommand: "echo nope",
        git: { deploymentEnabled: { "*": true } },
      },
    });

    expect(failedLabels(checks)).not.toHaveLength(0);
    expect(formatDeploymentDisciplineReport(checks)).toContain(
      "Overall: BLOCKED",
    );
  });

  it("accepts protected GitHub branches with required checks and force pushes disabled", () => {
    const developChecks = validateGitHubBranchProtection({
      branch: "develop",
      protection: developBranchProtection,
      branchRule: branchProtectionRule,
      requiredContexts: ["ci-gate", "integration-gate"],
      forbiddenContexts: ["e2e-gate", "e2e-smoke-gate", "release-source-gate"],
    });

    const productionChecks = validateGitHubBranchProtection({
      branch: "production",
      protection: branchProtection,
      branchRule: branchProtectionRule,
      requiredContexts: ["ci-gate", "integration-gate", "e2e-gate"],
      forbiddenContexts: ["e2e-smoke-gate", "release-source-gate"],
    });

    expect(failedLabels(developChecks)).toEqual([]);
    expect(failedLabels(productionChecks)).toEqual([]);
  });

  it("accepts the current native review settings without demanding commit identity", () => {
    const develop = validateGitHubBranchProtection({
      branch: "develop",
      protection: {
        ...developBranchProtection,
        required_pull_request_reviews: { required_approving_review_count: 0 },
      },
      branchRule: branchProtectionRule,
      requiredApprovingReviewCount: 0,
      requiredContexts: ["ci-gate"],
    });

    const production = validateGitHubBranchProtection({
      branch: "production",
      protection: {
        ...branchProtection,
        required_pull_request_reviews: null,
      },
      branchRule: branchProtectionRule,
      requiredApprovingReviewCount: null,
      requiredContexts: ["ci-gate", "e2e-gate"],
    });

    expect(failedLabels(develop)).toEqual([]);
    expect(failedLabels(production)).toEqual([]);
  });

  it("detects extra broad E2E requirements on develop branch protection", () => {
    const checks = validateGitHubBranchProtection({
      branch: "develop",
      protection: {
        ...developBranchProtection,
        required_status_checks: {
          strict: true,
          contexts: [
            "ci-gate",
            "integration-gate",
            "e2e-smoke-gate",
            "e2e-gate",
          ],
        },
      },
      branchRule: branchProtectionRule,
      requiredContexts: ["ci-gate", "integration-gate"],
      forbiddenContexts: ["e2e-gate", "e2e-smoke-gate", "release-source-gate"],
    });

    expect(failedLabels(checks)).toEqual(
      expect.arrayContaining([
        "develop does not require e2e-gate",
        "develop does not require e2e-smoke-gate",
      ]),
    );
  });

  it("detects missing GitHub status checks and enabled force pushes", () => {
    const checks = validateGitHubBranchProtection({
      branch: "production",
      protection: {
        ...branchProtection,
        required_status_checks: { strict: false, contexts: [] },
      },
      branchRule: {
        allowsForcePushes: true,
      },
      requiredContexts: ["ci-gate", "integration-gate", "e2e-gate"],
    });

    expect(failedLabels(checks)).toEqual(
      expect.arrayContaining([
        "production force pushes disabled",
        "production requires up-to-date status checks",
        "production requires ci-gate",
        "production requires integration-gate",
        "production requires e2e-gate",
      ]),
    );
  });

  it("detects required deployments for disabled Vercel Preview environments", () => {
    const checks = validateGitHubBranchProtection({
      branch: "develop",
      protection: developBranchProtection,
      branchRule: {
        ...branchProtectionRule,
        requiresDeployments: true,
        requiredDeploymentEnvironments: [
          "Preview – admin",
          "Preview – donor",
          "Preview – missionary",
        ],
      },
      requiredContexts: ["ci-gate", "integration-gate"],
      forbiddenContexts: ["e2e-gate", "e2e-smoke-gate", "release-source-gate"],
    });

    expect(failedLabels(checks)).toEqual(
      expect.arrayContaining([
        "develop does not require disabled Vercel Preview deployments",
      ]),
    );
  });

  it("accepts Vercel project settings with affected builds and serialized branch queue", () => {
    const checks = validateVercelProjectSettings({
      project,
      settings: vercelSettings,
    });

    expect(failedLabels(checks)).toEqual([]);
  });

  it("detects disabled affected-project deployments and wrong build queue config", () => {
    const checks = validateVercelProjectSettings({
      project,
      settings: {
        ...vercelSettings,
        enableAffectedProjectsDeployments: false,
        resourceConfig: {
          buildQueue: {
            configuration: "SKIP_NAMESPACE_QUEUE",
          },
        },
      },
    });

    expect(failedLabels(checks)).toEqual(
      expect.arrayContaining([
        "admin affected-project deployments enabled",
        "admin build queue is serialized per branch",
      ]),
    );
  });
});
