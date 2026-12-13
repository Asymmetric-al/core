import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  formatDeploymentDisciplineReport,
  validateGitHubBranchProtection,
  validateLocalVercelConfig,
  validateVercelProjectSettings,
} from "../../../scripts/verify/deployment-discipline.mjs";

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
  it("keeps the required production E2E gate bounded for CI spend control", () => {
    const workflow = readFileSync(
      ".github/workflows/ci-integration.yml",
      "utf-8",
    );

    const packageJson = JSON.parse(readFileSync("package.json", "utf-8")) as {
      scripts: Record<string, string>;
    };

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
    expect(packageJson.scripts["test:e2e:smoke"]).toContain(
      "tests/e2e/usability-smoke.spec.ts",
    );
    expect(packageJson.scripts["test:e2e:smoke"]).toContain(
      "tests/e2e/support-hub.smoke.spec.ts",
    );
    expect(packageJson.scripts["test:e2e:production-gate"]).toContain(
      "tests/e2e/usability-smoke.spec.ts",
    );
    expect(packageJson.scripts["test:e2e:production-gate"]).toContain(
      "tests/e2e/support-hub.smoke.spec.ts",
    );
    expect(packageJson.scripts["test:e2e:cms"]).toContain("@cms-local");
  });

  it("accepts the source-controlled app Vercel configs", () => {
    for (const appProject of projects) {
      const config = JSON.parse(
        readFileSync(appProject.vercelConfigPath, "utf-8"),
      );

      const checks = validateLocalVercelConfig({
        project: appProject,
        config,
      });

      expect(checks.every((item) => item.ok)).toBe(true);
    }
  });

  it("accepts local Vercel config with ignored builds and no Git deployments at all", () => {
    const checks = validateLocalVercelConfig({ project, config: localConfig });

    expect(checks).toEqual(
      expect.arrayContaining([expect.objectContaining({ ok: true })]),
    );
    expect(checks.every((item) => item.ok)).toBe(true);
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

    expect(checks.filter((item) => !item.ok).map((item) => item.label)).toEqual(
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

    expect(checks.filter((item) => !item.ok).map((item) => item.label)).toEqual(
      [
        "admin production deployments are staged (custom domains not auto-assigned)",
      ],
    );
  });

  it("detects bad local Vercel gates", () => {
    const checks = validateLocalVercelConfig({
      project,
      config: {
        ignoreCommand: "echo nope",
        git: { deploymentEnabled: { "*": true } },
      },
    });

    expect(checks.some((item) => !item.ok)).toBe(true);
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

    expect(developChecks.every((item) => item.ok)).toBe(true);
    expect(productionChecks.every((item) => item.ok)).toBe(true);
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

    expect(develop.every((item) => item.ok)).toBe(true);
    expect(production.every((item) => item.ok)).toBe(true);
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

    expect(checks.filter((item) => !item.ok).map((item) => item.label)).toEqual(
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

    expect(checks.filter((item) => !item.ok).map((item) => item.label)).toEqual(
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

    expect(checks.filter((item) => !item.ok).map((item) => item.label)).toEqual(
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

    expect(checks.every((item) => item.ok)).toBe(true);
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

    expect(checks.filter((item) => !item.ok).map((item) => item.label)).toEqual(
      expect.arrayContaining([
        "admin affected-project deployments enabled",
        "admin build queue is serialized per branch",
      ]),
    );
  });
});
