#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import {
  PROJECTS,
  isBranchDeploymentEnabled,
  parseVercelProjectDetails,
} from "./vercel-production-readiness.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const DEFAULT_REPO = "Asymmetric-al/core";
const DEFAULT_SCOPE = "asymmetric-al";
const PRODUCTION_BRANCH = "production";
const DEVELOPMENT_BRANCH = "develop";
const GITHUB_ACTIONS_APP_ID = 15_368;
const REQUIRED_BUILD_QUEUE_CONFIGURATION = "WAIT_FOR_NAMESPACE_QUEUE";

const DEVELOP_CONTEXTS = [
  "api-contract",
  "ci-gate",
  "e2e-smoke-gate",
  "local-supabase",
  "local-supabase-auth-mail-a",
  "local-supabase-auth-mail-b",
  "migrate",
  "smoke",
];

const DEVELOP_QUEUE_PARAMETERS = {
  merge_method: "MERGE",
  max_entries_to_build: 3,
  min_entries_to_merge: 1,
  max_entries_to_merge: 5,
  min_entries_to_merge_wait_minutes: 1,
  grouping_strategy: "ALLGREEN",
  check_response_timeout_minutes: 120,
};

export const EXPECTED_IGNORE_COMMANDS = Object.freeze({
  admin: "node ../../scripts/vercel/should-ignore-build.mjs admin",
  donor: "node ../../scripts/vercel/should-ignore-build.mjs donor",
  missionary: "node ../../scripts/vercel/should-ignore-build.mjs missionary",
});

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

function parseJson(text, fallback = {}) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function check(ok, label, detail) {
  return { ok, label, detail };
}

function requireCheck(checks, ok, label, detail) {
  checks.push(check(ok, label, detail));
}

function readLocalVercelConfig(project) {
  return parseJson(readFileSync(project.vercelConfigPath, "utf-8"));
}

function listEnabledBranches(config) {
  const setting = config?.git?.deploymentEnabled;

  if (!setting || typeof setting !== "object") {
    return [];
  }

  return Object.entries(setting)
    .filter(([, enabled]) => enabled === true)
    .map(([branch]) => branch)
    .sort();
}

export function validateLocalVercelConfig({ project, config }) {
  const checks = [];
  const expectedIgnoreCommand = EXPECTED_IGNORE_COMMANDS[project.key];
  const enabledBranches = listEnabledBranches(config);

  requireCheck(
    checks,
    config?.ignoreCommand === expectedIgnoreCommand,
    `${project.project} ignored-build command`,
    config?.ignoreCommand ?? "<missing>",
  );
  // Plan 7.4: production deploys only through the release job, which stages,
  // health-checks and promotes; a Git push to production deploys nothing.
  requireCheck(
    checks,
    !isBranchDeploymentEnabled(config, PRODUCTION_BRANCH),
    `${project.project} disables ${PRODUCTION_BRANCH} Git deployments (the release job deploys)`,
    JSON.stringify(config?.git?.deploymentEnabled ?? null),
  );
  requireCheck(
    checks,
    !isBranchDeploymentEnabled(config, DEVELOPMENT_BRANCH),
    `${project.project} disables automatic ${DEVELOPMENT_BRANCH} deployments`,
    JSON.stringify(config?.git?.deploymentEnabled ?? null),
  );
  requireCheck(
    checks,
    !isBranchDeploymentEnabled(config, "main") &&
      !isBranchDeploymentEnabled(config, "feature/example"),
    `${project.project} blocks non-release Git deployments`,
    JSON.stringify(config?.git?.deploymentEnabled ?? null),
  );
  requireCheck(
    checks,
    enabledBranches.length === 0,
    `${project.project} enabled Git deployment branch list is empty`,
    enabledBranches.join(", ") || "<none>",
  );

  return checks;
}

function contextNames(protection) {
  const checks = protection?.required_status_checks?.checks;

  if (Array.isArray(checks) && checks.length > 0) {
    return checks
      .map((item) => item?.context)
      .filter((context) => typeof context === "string");
  }

  const contexts = protection?.required_status_checks?.contexts;

  return Array.isArray(contexts) ? contexts : [];
}

function deploymentEnvironmentNames({ protection, branchRule }) {
  if (Array.isArray(branchRule?.requiredDeploymentEnvironments)) {
    return branchRule.requiredDeploymentEnvironments;
  }

  const environments = protection?.required_deployments?.environments;

  if (Array.isArray(environments)) {
    return environments
      .map((environment) => environment?.name)
      .filter((name) => typeof name === "string");
  }

  return [];
}

function mergeQueueRule(rules) {
  if (!Array.isArray(rules)) {
    return null;
  }

  const queues = rules.filter((rule) => rule?.type === "merge_queue");

  return queues.length === 1 ? queues[0] : null;
}

function developQueueProblem(queue, checks) {
  const active = mergeQueueRule(queue?.activeRules);
  const ruleset = queue?.ruleset;
  const repo = queue?.repo;

  if (
    !repo ||
    active?.ruleset_source_type !== "Repository" ||
    active.ruleset_source !== repo ||
    !Number.isSafeInteger(active.ruleset_id) ||
    active.ruleset_id <= 0 ||
    !isDeepStrictEqual(active.parameters, DEVELOP_QUEUE_PARAMETERS)
  ) {
    return "missing or unexpected effective develop merge queue";
  }

  if (
    ruleset?.id !== active.ruleset_id ||
    ruleset.source_type !== "Repository" ||
    ruleset.source !== repo ||
    ruleset.target !== "branch" ||
    ruleset.enforcement !== "active" ||
    !isDeepStrictEqual(ruleset.bypass_actors, []) ||
    !isDeepStrictEqual(ruleset.conditions?.ref_name, {
      include: [`refs/heads/${DEVELOPMENT_BRANCH}`],
      exclude: [],
    }) ||
    !isDeepStrictEqual(
      mergeQueueRule(ruleset.rules)?.parameters,
      active.parameters,
    )
  ) {
    return "unconfirmed, inactive or bypassable develop queue ruleset";
  }

  if (
    !Array.isArray(checks) ||
    checks.length !== DEVELOP_CONTEXTS.length ||
    queue.activeRules.some((rule) => rule?.type === "required_status_checks") ||
    !DEVELOP_CONTEXTS.every((context) =>
      checks.some(
        (item) =>
          item?.context === context && item.app_id === GITHUB_ACTIONS_APP_ID,
      ),
    )
  ) {
    return "expected exactly the eight required GitHub Actions checks";
  }

  return null;
}

export function validateGitHubBranchProtection({
  branch,
  protection,
  branchRule,
  queue = {},
  requiredApprovingReviewCount = /** @type {number | null} */ (1),
  requiredContexts,
  forbiddenContexts = /** @type {readonly string[]} */ ([]),
}) {
  const checks = [];
  const contexts = contextNames(protection);
  const status = protection?.required_status_checks;
  const useQueue = branch === DEVELOPMENT_BRANCH && status?.strict === false;

  const queueProblem = useQueue
    ? developQueueProblem(queue, status.checks)
    : null;

  const requiredDeploymentEnvironments = deploymentEnvironmentNames({
    protection,
    branchRule,
  });

  const forcePushesAllowed =
    typeof branchRule?.allowsForcePushes === "boolean"
      ? branchRule.allowsForcePushes
      : protection?.allow_force_pushes?.enabled;

  const requiresDeployments =
    typeof branchRule?.requiresDeployments === "boolean"
      ? branchRule.requiresDeployments
      : requiredDeploymentEnvironments.length > 0;

  requireCheck(
    checks,
    forcePushesAllowed === false,
    `${branch} force pushes disabled`,
    `allowsForcePushes=${forcePushesAllowed ?? "unknown"}`,
  );
  requireCheck(
    checks,
    useQueue ? queueProblem === null : status?.strict === true,
    `${branch} requires up-to-date status checks`,
    useQueue
      ? (queueProblem ??
          "strict=false, active ALLGREEN merge queue without bypass actors")
      : `strict=${status?.strict ?? "unknown"}`,
  );

  for (const context of requiredContexts) {
    requireCheck(
      checks,
      contexts.includes(context),
      `${branch} requires ${context}`,
      contexts.join(", ") || "<none>",
    );
  }

  for (const context of forbiddenContexts) {
    requireCheck(
      checks,
      !contexts.includes(context),
      `${branch} does not require ${context}`,
      contexts.join(", ") || "<none>",
    );
  }

  const reviewCount =
    protection?.required_pull_request_reviews?.required_approving_review_count;

  requireCheck(
    checks,
    (reviewCount ?? null) === requiredApprovingReviewCount,
    `${branch} requires ${requiredApprovingReviewCount ?? "no"} approving reviews`,
    `required_approving_review_count=${reviewCount ?? "unknown"}`,
  );
  requireCheck(
    checks,
    requiresDeployments === false &&
      requiredDeploymentEnvironments.length === 0,
    `${branch} does not require disabled Vercel Preview deployments`,
    requiredDeploymentEnvironments.join(", ") || "requiresDeployments=false",
  );

  return checks;
}

function resolveBuildQueueConfiguration(settings) {
  return (
    settings?.resourceConfig?.buildQueue?.configuration ??
    settings?.defaultResourceConfig?.buildQueue?.configuration ??
    null
  );
}

export function validateVercelProjectSettings({ project, settings }) {
  const checks = [];
  const projectDetails = parseVercelProjectDetails(JSON.stringify(settings));
  const buildQueueConfiguration = resolveBuildQueueConfiguration(settings);

  requireCheck(
    checks,
    projectDetails.productionBranch === PRODUCTION_BRANCH,
    `${project.project} production branch is ${PRODUCTION_BRANCH}`,
    projectDetails.productionBranch || "<unknown>",
  );
  requireCheck(
    checks,
    settings?.previewDeploymentsDisabled === true,
    `${project.project} preview deployments disabled`,
    `previewDeploymentsDisabled=${settings?.previewDeploymentsDisabled ?? "unknown"}`,
  );
  // With auto-assignment off, a production-target deployment is staged: it
  // gets no production domain until the release job promotes it.
  requireCheck(
    checks,
    settings?.autoAssignCustomDomains === false,
    `${project.project} production deployments are staged (custom domains not auto-assigned)`,
    `autoAssignCustomDomains=${settings?.autoAssignCustomDomains ?? "unknown"}`,
  );
  requireCheck(
    checks,
    settings?.enableAffectedProjectsDeployments === true,
    `${project.project} affected-project deployments enabled`,
    `enableAffectedProjectsDeployments=${settings?.enableAffectedProjectsDeployments ?? "unknown"}`,
  );
  requireCheck(
    checks,
    buildQueueConfiguration === REQUIRED_BUILD_QUEUE_CONFIGURATION,
    `${project.project} build queue is serialized per branch`,
    `buildQueue.configuration=${buildQueueConfiguration ?? "unknown"}`,
  );

  return checks;
}

export function formatDeploymentDisciplineReport(checks) {
  const lines = ["# Deployment Discipline", ""];

  for (const item of checks) {
    lines.push(`- ${item.ok ? "PASS" : "FAIL"} ${item.label}: ${item.detail}`);
  }

  const failed = checks.filter((item) => !item.ok);
  lines.push(
    "",
    failed.length === 0
      ? "Overall: READY"
      : `Overall: BLOCKED (${failed.length} failed checks)`,
    "",
  );

  return lines.join("\n");
}

function readDefaultBranch(repo) {
  const output = run("gh", [
    "repo",
    "view",
    repo,
    "--json",
    "defaultBranchRef",
  ]);

  const parsed = parseJson(output);

  return parsed?.defaultBranchRef?.name ?? "";
}

function readGitHubProtection(repo, branch) {
  const output = run("gh", [
    "api",
    `repos/${repo}/branches/${branch}/protection`,
  ]);

  return parseJson(output);
}

function readDevelopQueue(repo, protection) {
  if (protection?.required_status_checks?.strict !== false) {
    return {};
  }

  const pages = parseJson(
    run("gh", [
      "api",
      `repos/${repo}/rules/branches/${DEVELOPMENT_BRANCH}`,
      "--paginate",
      "--slurp",
    ]),
  );

  const activeRules =
    Array.isArray(pages) && pages.every(Array.isArray) ? pages.flat() : [];

  const id = mergeQueueRule(activeRules)?.ruleset_id;

  const ruleset =
    Number.isSafeInteger(id) && id > 0
      ? parseJson(run("gh", ["api", `repos/${repo}/rulesets/${id}`]))
      : null;

  return { repo, activeRules, ruleset };
}

function readGitHubBranchProtectionRule(repo, branch) {
  const [owner, name] = repo.split("/");

  const output = run("gh", [
    "api",
    "graphql",
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-f",
    "query=query($owner:String!, $name:String!) { repository(owner:$owner, name:$name) { branchProtectionRules(first: 50) { nodes { pattern allowsForcePushes requiresDeployments requiredDeploymentEnvironments } } } }",
  ]);

  const parsed = parseJson(output);
  const rules = parsed?.data?.repository?.branchProtectionRules?.nodes ?? [];

  return rules.find((rule) => rule?.pattern === branch) ?? null;
}

function readVercelProject(project, scope) {
  const output = run("vercel", [
    "api",
    `/v10/projects/${project.project}`,
    "--scope",
    scope,
    "--raw",
  ]);

  return parseJson(output);
}

function parseArgs(argv) {
  const args = {
    repo: DEFAULT_REPO,
    scope: DEFAULT_SCOPE,
    skipRemote: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--repo") {
      args.repo = argv.at(index + 1) ?? args.repo;
      index += 1;
    } else if (arg === "--scope") {
      args.scope = argv.at(index + 1) ?? args.scope;
      index += 1;
    } else if (arg === "--skip-remote") {
      args.skipRemote = true;
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    }
  }

  return args;
}

function printHelp() {
  console.log(`Usage: node scripts/verify/deployment-discipline.mjs [options]

Verifies that local Vercel config, GitHub branch protection, and Vercel project
settings match the production deployment discipline policy.

Options:
  --repo <owner/name>  GitHub repository. Default: ${DEFAULT_REPO}
  --scope <team>      Vercel team scope. Default: ${DEFAULT_SCOPE}
  --skip-remote       Check only source-controlled local configuration
  -h, --help          Show this help
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();

    return;
  }

  const checks = [];

  for (const project of PROJECTS) {
    checks.push(
      ...validateLocalVercelConfig({
        project,
        config: readLocalVercelConfig(project),
      }),
    );
  }

  if (!args.skipRemote) {
    const defaultBranch = readDefaultBranch(args.repo);

    const developProtection = readGitHubProtection(
      args.repo,
      DEVELOPMENT_BRANCH,
    );

    requireCheck(
      checks,
      defaultBranch === DEVELOPMENT_BRANCH,
      `GitHub default branch is ${DEVELOPMENT_BRANCH}`,
      defaultBranch || "<unknown>",
    );

    checks.push(
      ...validateGitHubBranchProtection({
        branch: PRODUCTION_BRANCH,
        protection: readGitHubProtection(args.repo, PRODUCTION_BRANCH),
        branchRule: readGitHubBranchProtectionRule(
          args.repo,
          PRODUCTION_BRANCH,
        ),
        requiredApprovingReviewCount: null,
        requiredContexts: [
          "ci-gate",
          "e2e-gate",
          "e2e-smoke-gate",
          "migrate",
          "release-source-gate",
          "smoke",
        ],
      }),
      ...validateGitHubBranchProtection({
        branch: DEVELOPMENT_BRANCH,
        protection: developProtection,
        queue: readDevelopQueue(args.repo, developProtection),
        branchRule: readGitHubBranchProtectionRule(
          args.repo,
          DEVELOPMENT_BRANCH,
        ),
        requiredApprovingReviewCount: 0,
        requiredContexts: DEVELOP_CONTEXTS,
        forbiddenContexts: ["e2e-gate", "release-source-gate"],
      }),
    );

    for (const project of PROJECTS) {
      checks.push(
        ...validateVercelProjectSettings({
          project,
          settings: readVercelProject(project, args.scope),
        }),
      );
    }
  }

  console.log(formatDeploymentDisciplineReport(checks));

  if (checks.some((item) => !item.ok)) {
    process.exitCode = 1;
  }
}

const isDirectRun = invokedDirectly(import.meta.url);

if (isDirectRun) {
  await main();
}
