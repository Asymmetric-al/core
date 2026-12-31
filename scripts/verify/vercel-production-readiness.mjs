#!/usr/bin/env node

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  APP_BASE_PATHS,
  frontUpstreamOrigin,
  resolveServeUnderPaths,
} from "../release/serve-under-paths.mjs";
import {
  BYPASS_SECRETS,
  MIGRATION_HEALTH_PATH,
} from "../release/vercel-release.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { run } from "../lib/run-command.mjs";

const DEFAULT_SCOPE = "asymmetric-al";
const ADMIN_PRODUCTION_ORIGIN = "https://admin.asymmetric.al";

const isNonEmpty = (value) => typeof value === "string" && value.length > 0;
const hasPrefix = (prefix) => (value) => value.startsWith(prefix);
const hasMinLength = (length) => (value) => value.length >= length;
const isBooleanString = (value) => value === "true" || value === "false";

const isUrl = (value) => URL.canParse(value);

const isPostgresUrl = (value) =>
  value.startsWith("postgres://") || value.startsWith("postgresql://");

/**
 * A Postgres URL that logs in as `role` on a Supabase project, directly or
 * through the session pooler. Plan 7.2: no application runtime holds
 * `postgres`; Payload's runtime logs in as cms_runtime.
 */
export const isRoleLoginUrl = (role) => (value) => {
  if (!isPostgresUrl(value)) {
    return false;
  }

  try {
    const user = decodeURIComponent(new URL(value).username);

    return user === role || user.startsWith(`${role}.`);
  } catch {
    return false;
  }
};

/**
 * Names that carry a Postgres connection string. No application environment
 * may hold one (plan 7.2 and the WP1 exit): migrations run only in the release
 * job. The POSTGRES_* names are the ones the Vercel Supabase integration adds.
 */
export const FORBIDDEN_RUNTIME_ENV_NAMES = Object.freeze([
  "SUPABASE_DB_URL",
  "DATABASE_URL",
  "DIRECT_URL",
  "DB_URL",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "POSTGRES_PRISMA_URL",
  "POSTGRES_PASSWORD",
]);

const TURNSTILE_KEY_NAMES = [
  "TURNSTILE_SECRET_KEY",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
];

const TURNSTILE_TESTING_KEY = /^[1-3]x0{20,}[A-Z]{2}$/;

export function turnstileTestingEnv(envValues) {
  return TURNSTILE_KEY_NAMES.flatMap((key) =>
    typeof envValues[key] === "string" &&
    TURNSTILE_TESTING_KEY.test(envValues[key].trim())
      ? [
          {
            key,
            reason:
              "is one of Cloudflare's published Turnstile testing keys, which pass every challenge",
          },
        ]
      : [],
  );
}

const required = (key, reason = "must be set", validate = isNonEmpty) => ({
  key,
  reason,
  validate,
});

function pathMode(env) {
  try {
    return resolveServeUnderPaths(env);
  } catch {
    throw new Error("Invalid CORE_SERVE_UNDER_PATHS");
  }
}

const stampKey = (key) =>
  required(
    key,
    "must be at least 32 UTF-8 bytes",
    (value) => Buffer.byteLength(value, "utf-8") >= 32,
  );

const agentConnections = required(
  "AGENT_CONNECTIONS_ENABLED",
  "must be true or false",
  isBooleanString,
);

const pathRequirements = {
  admin: [stampKey("FRONT_STAMP_KEY")],
  missionary: [stampKey("FRONT_STAMP_KEY")],
  donor: [
    stampKey("FRONT_STAMP_KEY_ADMIN"),
    stampKey("FRONT_STAMP_KEY_MISSIONARY"),
    required(
      "FRONT_ADMIN_ORIGIN",
      "must be a canonical upstream origin",
      frontUpstreamOrigin,
    ),
    required(
      "FRONT_MISSIONARY_ORIGIN",
      "must be a canonical upstream origin",
      frontUpstreamOrigin,
    ),
  ],
};

const COMMON_REQUIRED_ENV = [
  required("NEXT_PUBLIC_SUPABASE_URL", "must be a URL", isUrl),
  required("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
  required("SUPABASE_SERVICE_ROLE_KEY"),
  required(
    "SUPABASE_SECRET_KEY",
    "must start with sb_secret_",
    hasPrefix("sb_secret_"),
  ),
  required("NEXT_PUBLIC_APP_URL", "must be a URL", isUrl),
  required("NEXT_PUBLIC_SITE_URL", "must be a URL", isUrl),
  required("NEXT_PUBLIC_MAIN_DOMAIN"),
  required(
    "NEXT_PUBLIC_CLOUDINARY_ENABLED",
    "must be true or false",
    isBooleanString,
  ),
  required("STRIPE_SECRET_KEY", "must start with sk_", hasPrefix("sk_")),
  required(
    "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
    "must start with pk_",
    hasPrefix("pk_"),
  ),
  required("INNGEST_EVENT_KEY"),
  required(
    "INNGEST_SIGNING_KEY",
    "must start with signkey-",
    hasPrefix("signkey-"),
  ),
  required("SENTRY_DSN", "must be a URL", isUrl),
  required("NEXT_PUBLIC_SENTRY_DSN", "must be a URL", isUrl),
  required("RESEND_API_KEY", "must start with re_", hasPrefix("re_")),
  required(
    "RESEND_WEBHOOK_SECRET",
    "must start with whsec_",
    hasPrefix("whsec_"),
  ),
  required(
    "RESEND_ENCRYPTION_KEY",
    "must be at least 32 characters",
    hasMinLength(32),
  ),
];

export const PROJECTS = [
  {
    key: "admin",
    project: "admin",
    vercelConfigPath: "apps/admin/vercel.json",
    healthUrl: `${ADMIN_PRODUCTION_ORIGIN}/api/health`,
    requiredEnv: [
      ...COMMON_REQUIRED_ENV,
      required(
        "PAYLOAD_DATABASE_URI",
        "must be a Postgres URL that logs in as cms_runtime",
        isRoleLoginUrl("cms_runtime"),
      ),
      required("PAYLOAD_SECRET"),
      required("NEXT_PUBLIC_DONOR_URL", "must be a URL", isUrl),
      required("DONOR_APP_URL", "must be a URL", isUrl),
    ],
  },
  {
    key: "donor",
    project: "donor",
    vercelConfigPath: "apps/donor/vercel.json",
    healthUrl: "https://donor.asymmetric.al/api/health",
    requiredEnv: COMMON_REQUIRED_ENV,
  },
  {
    key: "missionary",
    project: "missionary",
    vercelConfigPath: "apps/missionary/vercel.json",
    healthUrl: "https://missionary.asymmetric.al/api/health",
    requiredEnv: COMMON_REQUIRED_ENV,
  },
];

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function parseVercelEnvEntries(jsonText) {
  const parsed = parseJson(jsonText, {});
  const envs = Array.isArray(parsed.envs) ? parsed.envs : [];

  return envs
    .map((env) => ({
      key: env?.key,
      type: env?.type,
    }))
    .filter((env) => typeof env.key === "string" && env.key.length > 0)
    .sort((a, b) => a.key.localeCompare(b.key));
}

export function parseVercelEnvKeys(jsonText) {
  return parseVercelEnvEntries(jsonText).map((env) => env.key);
}

function appliesToProduction(env) {
  if (env?.gitBranch) {
    return false;
  }

  if (env?.target === "production") {
    return true;
  }

  if (Array.isArray(env?.target)) {
    return env.target.includes("production");
  }

  if (
    Array.isArray(env?.customEnvironmentIds) &&
    env.customEnvironmentIds.length > 0
  ) {
    return false;
  }

  return env?.target === undefined;
}

function isSharedEnvEntry(env) {
  return (
    Array.isArray(env?.projectId) ||
    env?.shared === true ||
    env?.source === "shared"
  );
}

export function resolveProductionEnv(jsonText) {
  const parsed = parseJson(jsonText, {});
  const envs = Array.isArray(parsed.envs) ? parsed.envs : [];
  const byKey = new Map();

  for (const env of envs) {
    if (typeof env?.key !== "string" || env.key.length === 0) {
      continue;
    }

    if (!appliesToProduction(env)) {
      continue;
    }

    const list = byKey.get(env.key) ?? [];
    list.push(env);
    byKey.set(env.key, list);
  }

  const keys = [...byKey.keys()].sort((a, b) => a.localeCompare(b));
  const types = {};

  for (const key of keys) {
    const entries = byKey.get(key);
    const projectEntries = entries.filter((env) => !isSharedEnvEntry(env));
    const effective = projectEntries.length > 0 ? projectEntries : entries;

    if (effective.every((env) => env?.type === "sensitive")) {
      types[key] = "sensitive";
    } else {
      const nonSensitive = effective.find((env) => env?.type !== "sensitive");
      types[key] = nonSensitive?.type;
    }
  }

  return { keys, types };
}

export function resolveProductionEnvTypes(jsonText) {
  return resolveProductionEnv(jsonText).types;
}

export function parseVercelDeployments(jsonText) {
  const parsed = parseJson(jsonText, {});

  let deployments = [];

  if (Array.isArray(parsed.deployments)) {
    deployments = parsed.deployments;
  } else if (Array.isArray(parsed)) {
    deployments = parsed;
  }

  return deployments.map((deployment) => ({
    url: deployment.url ?? deployment.name ?? "",
    state: deployment.state ?? "",
    target: deployment.target ?? "",
    createdAt: deployment.createdAt ?? null,
    commitSha: deployment.meta?.githubCommitSha ?? "",
    commitRef: deployment.meta?.githubCommitRef ?? "",
  }));
}

export function parseVercelProjectDetails(jsonText) {
  const parsed = parseJson(jsonText, {});

  return {
    productionBranch:
      typeof parsed?.link?.productionBranch === "string"
        ? parsed.link.productionBranch
        : "",
  };
}

function escapeRegExp(value) {
  return value.replaceAll(/[|\\{}()[\]^$+?.]/g, "\\$&");
}

export function branchPatternMatches(pattern, branch) {
  if (pattern === branch) {
    return true;
  }

  const regex = new RegExp(
    `^${pattern.split("*").map(escapeRegExp).join(".*")}$`,
  );

  return regex.test(branch);
}

export function isBranchDeploymentEnabled(vercelConfig, branch) {
  const setting = vercelConfig?.git?.deploymentEnabled;

  if (typeof setting === "boolean") {
    return setting;
  }

  if (!setting || typeof setting !== "object") {
    return true;
  }

  const matchingValues = Object.entries(setting)
    .filter(([pattern]) => branchPatternMatches(pattern, branch))
    .map(([, enabled]) => enabled);

  if (matchingValues.some((enabled) => enabled === true)) {
    return true;
  }

  if (matchingValues.some((enabled) => enabled === false)) {
    return false;
  }

  return true;
}

function parseDotEnvValue(value) {
  const trimmed = value.trim();

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed;
}

export function parseDotEnv(text) {
  const values = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();

    if (!line || line.startsWith("#")) {
      continue;
    }

    const normalizedLine = line.startsWith("export ") ? line.slice(7) : line;
    const equalsIndex = normalizedLine.indexOf("=");

    if (equalsIndex === -1) {
      continue;
    }

    const key = normalizedLine.slice(0, equalsIndex).trim();
    const value = normalizedLine.slice(equalsIndex + 1);

    if (!key) {
      continue;
    }

    values[key] = parseDotEnvValue(value);
  }

  return values;
}

function requirementKey(requirement) {
  return typeof requirement === "string" ? requirement : requirement.key;
}

export function missingEnvKeys(envKeys, requiredEnv) {
  const present = new Set(envKeys);

  return requiredEnv
    .map((requirement) => requirementKey(requirement))
    .filter((key) => !present.has(key));
}

export function missingEnvValues(envValues, requiredEnv) {
  return requiredEnv
    .map((requirement) => requirementKey(requirement))
    .filter((key) => !isNonEmpty(envValues[key]));
}

const SENSITIVE_PLACEHOLDER = "[SENSITIVE]";

const LITERAL_PLACEHOLDER_REASON =
  "holds the Vercel CLI's placeholder text `[SENSITIVE]`: the variable is not of type sensitive, so this is its stored value, or its type could not be confirmed";

function isSensitivePlaceholderText(value) {
  return (
    typeof value === "string" &&
    value.toLowerCase() === SENSITIVE_PLACEHOLDER.toLowerCase()
  );
}

function isSensitivePlaceholder(key, envValues, envTypes) {
  const value = envValues[key];

  return (
    envTypes?.[key] === "sensitive" &&
    (!isNonEmpty(value) || isSensitivePlaceholderText(value))
  );
}

export function invalidEnvValues(envValues, requiredEnv, envTypes = {}) {
  return requiredEnv.flatMap((requirement) => {
    const key = requirementKey(requirement);
    const value = envValues[key];

    if (!isNonEmpty(value)) {
      return [];
    }

    if (isSensitivePlaceholder(key, envValues, envTypes)) {
      return [];
    }

    if (isSensitivePlaceholderText(value)) {
      return [
        {
          key,
          reason: LITERAL_PLACEHOLDER_REASON,
        },
      ];
    }

    if (typeof requirement === "string" || requirement.validate(value)) {
      return [];
    }

    return [
      {
        key: requirement.key,
        reason: requirement.reason,
      },
    ];
  });
}

function hiddenEnvValues(envKeys, envValues, envTypes, requiredEnv) {
  const present = new Set(envKeys);

  return requiredEnv
    .map((requirement) => requirementKey(requirement))
    .filter(
      (key) =>
        present.has(key) &&
        (!Object.hasOwn(envValues, key) ||
          isSensitivePlaceholder(key, envValues, envTypes)),
    );
}

function visiblyEmptyEnvValues(envKeys, envValues, envTypes, requiredEnv) {
  const present = new Set(envKeys);

  return requiredEnv
    .map((requirement) => requirementKey(requirement))
    .filter(
      (key) =>
        present.has(key) &&
        Object.hasOwn(envValues, key) &&
        !isNonEmpty(envValues[key]) &&
        !isSensitivePlaceholder(key, envValues, envTypes),
    );
}

function unique(values) {
  return [...new Set(values)];
}

export function summarizeProjectReadiness({
  project,
  envKeys,
  envTypes,
  envValues,
  deployments,
  commit,
  health,
  productionBranch,
  productionGitDeployments = false,
  requestedPaths = false,
}) {
  const resolvedEnvValues =
    envValues ??
    Object.fromEntries((envKeys ?? []).map((key) => [key, "present"]));

  const resolvedEnvKeys = envKeys ?? Object.keys(resolvedEnvValues);
  const resolvedEnvTypes = envTypes ?? {};
  const paths = pathMode(resolvedEnvValues) || requestedPaths;

  const requirements = [...project.requiredEnv];

  if (paths) {
    requirements.push(...pathRequirements[project.key]);
  }

  if (
    project.key === "donor" &&
    resolvedEnvValues.AGENT_CONNECTIONS_ENABLED === "true"
  ) {
    requirements.push(
      required(
        "AGENT_CONNECTIONS_ISSUER",
        `must be exactly ${ADMIN_PRODUCTION_ORIGIN}, with no slash or space at the end`,
        (value) => value === ADMIN_PRODUCTION_ORIGIN,
      ),
    );
  }

  const missingEnv = unique([
    ...missingEnvKeys(resolvedEnvKeys, requirements),
    ...visiblyEmptyEnvValues(
      resolvedEnvKeys,
      resolvedEnvValues,
      resolvedEnvTypes,
      requirements,
    ),
  ]);

  const invalidEnv = [
    ...invalidEnvValues(
      resolvedEnvValues,
      [...requirements, agentConnections],
      resolvedEnvTypes,
    ),
    ...turnstileTestingEnv(resolvedEnvValues),
  ];

  const unreadableEnv = hiddenEnvValues(
    resolvedEnvKeys,
    resolvedEnvValues,
    resolvedEnvTypes,
    [...requirements, agentConnections],
  );

  const deploymentForCommit = deployments.find(
    (deployment) =>
      deployment.commitSha === commit &&
      deployment.target === "production" &&
      deployment.state === "READY",
  );

  const latestDeployment = deployments[0] ?? null;
  const healthOk = health ? health.status >= 200 && health.status < 300 : false;

  const healthReleaseMatches = paths
    ? health?.releaseCommit === commit
    : !health?.releaseCommit ||
      health.releaseCommit === "unknown" ||
      health.releaseCommit === commit;

  const healthStateMatches = !paths || health?.serveUnderPaths === true;

  // Production deploys only through the release job, so Vercel's Git
  // integration must not deploy the production branch.
  const productionBranchReady =
    isNonEmpty(productionBranch) && productionGitDeployments === false;

  const forbiddenEnv = FORBIDDEN_RUNTIME_ENV_NAMES.filter((name) =>
    resolvedEnvKeys.includes(name),
  ).sort();

  return {
    key: project.key,
    project: project.project,
    ready:
      productionBranchReady &&
      forbiddenEnv.length === 0 &&
      missingEnv.length === 0 &&
      invalidEnv.length === 0 &&
      Boolean(deploymentForCommit) &&
      healthOk &&
      healthReleaseMatches &&
      healthStateMatches,
    missingEnv,
    invalidEnv,
    unreadableEnv,
    forbiddenEnv,
    deploymentForCommit: deploymentForCommit ?? null,
    latestDeployment,
    health: health ?? null,
    healthReleaseMatches,
    pathMode: paths,
    configuredPaths: pathMode(resolvedEnvValues),
    configuredAgentConnections: unreadableEnv.includes(agentConnections.key)
      ? null
      : resolvedEnvValues.AGENT_CONNECTIONS_ENABLED === "true",
    productionBranch: productionBranch ?? "",
    productionGitDeployments,
    vercelConfigPath: project.vercelConfigPath,
  };
}

function switchProblem(name, states) {
  return states.every(([, isOn]) => isOn === states[0]?.[1])
    ? []
    : [
        `${name} differs across projects: ${states
          .map(([key, isOn]) => `${key} ${isOn ? "on" : "off"}`)
          .join(", ")}`,
      ];
}

export function crossProjectSwitchProblem(reports) {
  const connections = reports.filter((report) =>
    ["admin", "donor"].includes(report.key),
  );

  const hidden = connections
    .filter((report) => report.configuredAgentConnections === null)
    .map((report) => report.key);

  const problems = [
    ...switchProblem(
      "CORE_SERVE_UNDER_PATHS",
      reports.map((report) => [report.key, report.configuredPaths]),
    ),
    ...(hidden.length === 0
      ? switchProblem(
          "AGENT_CONNECTIONS_ENABLED",
          connections.map((report) => [
            report.key,
            report.configuredAgentConnections,
          ]),
        )
      : [
          `AGENT_CONNECTIONS_ENABLED can't be read on ${hidden.join(" and ")}; it is no secret, so save it as plain text`,
        ]),
  ];

  return problems.length === 0 ? null : problems.join("; ");
}

export function readinessExitCode(reports) {
  return reports.some((report) => !report.ready) ||
    crossProjectSwitchProblem(reports) !== null
    ? 1
    : 0;
}

export function formatReadinessReport({ commit, reports }) {
  const lines = [
    "# Vercel Production Readiness",
    "",
    `Target commit: \`${commit}\``,
    "",
  ];

  for (const report of reports) {
    lines.push(
      `## ${report.project}`,
      "",
      `Status: ${report.ready ? "READY" : "BLOCKED"}`,
      "",
    );

    if (report.missingEnv.length > 0) {
      lines.push("Missing Production env values:");

      for (const key of report.missingEnv) {
        lines.push(`- \`${key}\``);
      }

      lines.push("");
    } else {
      lines.push("Missing Production env values: none", "");
    }

    if (report.invalidEnv.length > 0) {
      lines.push("Invalid Production env values:");

      for (const env of report.invalidEnv) {
        lines.push(`- \`${env.key}\`: ${env.reason}`);
      }

      lines.push("");
    } else {
      lines.push("Invalid Production env values: none", "");
    }

    if (report.forbiddenEnv.length > 0) {
      lines.push("Postgres connection strings in the application environment:");

      for (const key of report.forbiddenEnv) {
        lines.push(`- \`${key}\` (remove it; only the release job migrates)`);
      }

      lines.push("");
    }

    if (report.unreadableEnv.length > 0) {
      lines.push("Present but unreadable by Vercel CLI:");

      for (const key of report.unreadableEnv) {
        lines.push(`- \`${key}\``);
      }

      lines.push("");
    }

    if (report.productionBranch) {
      lines.push(
        `Production branch: \`${report.productionBranch}\`; Git deployments ${report.productionGitDeployments ? "ENABLED" : "disabled"} by \`${report.vercelConfigPath}\` (${report.productionGitDeployments ? "must be off: they bypass the release job" : "the release job deploys"})`,
      );
    } else {
      lines.push("Production branch: unknown");
    }

    lines.push("");

    if (report.deploymentForCommit) {
      lines.push(
        `Deployment for target commit: ${report.deploymentForCommit.url} (${report.deploymentForCommit.state})`,
      );
    } else {
      lines.push("Deployment for target commit: none READY in Production");
    }

    if (report.latestDeployment) {
      lines.push(
        `Latest deployment: ${report.latestDeployment.url} (${report.latestDeployment.state}, target=${report.latestDeployment.target || "preview"}, commit=${report.latestDeployment.commitSha || "unknown"}, ref=${report.latestDeployment.commitRef || "unknown"})`,
      );
    } else {
      lines.push("Latest deployment: none");
    }

    if (report.health) {
      lines.push(
        `Health check: HTTP ${report.health.status} at ${report.health.url}`,
      );

      if (report.health.bodyStatus) {
        lines.push(`Health body status: ${report.health.bodyStatus}`);
      }

      if (report.pathMode) {
        lines.push(
          `Release health commit: ${report.health.releaseCommit || "absent"} (${report.healthReleaseMatches ? "matches target" : "does not match target"})`,
        );
      } else if (report.health.releaseCommit) {
        lines.push(
          `Release health commit: ${report.health.releaseCommit} (${report.healthReleaseMatches ? "matches target or legacy-unknown" : "does not match target"})`,
        );
      }

      if (report.pathMode) {
        lines.push(
          `Release health serveUnderPaths: ${report.health.serveUnderPaths ?? "absent"} (expected true)`,
        );
      }

      if (report.health.surface) {
        lines.push(
          `Release health surface: ${report.health.surface}; environment: ${report.health.releaseEnvironment || "unknown"}; ref: ${report.health.releaseRef || "unknown"}`,
        );
      }

      if (report.health.supabaseCheck) {
        lines.push(
          `Release health Supabase check: ${report.health.supabaseCheck}`,
        );
      }

      if (typeof report.health.latencyMs === "number") {
        lines.push(`Health response latency: ${report.health.latencyMs}ms`);
      }
    } else {
      lines.push("Health check: not run");
    }

    lines.push("");
  }

  const differing = crossProjectSwitchProblem(reports);

  if (differing) {
    lines.push(`Switch: ${differing}`, "");
  }

  const blocked = [
    ...reports
      .filter((report) => !report.ready)
      .map((report) => report.project),
    ...(differing ? ["switch differs"] : []),
  ];

  lines.push(
    blocked.length === 0
      ? "Overall: READY"
      : `Overall: BLOCKED (${blocked.join(", ")})`,
    "",
  );

  return lines.join("\n");
}

function parseArgs(argv) {
  const args = {
    scope: DEFAULT_SCOPE,
    commit: null,
    skipHealth: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--scope") {
      args.scope = argv.at(index + 1) ?? args.scope;
      index += 1;
    } else if (arg === "--commit") {
      args.commit = argv.at(index + 1) ?? args.commit;
      index += 1;
    } else if (arg === "--skip-health") {
      args.skipHealth = true;
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    }
  }

  return args;
}

function printHelp() {
  console.log(`Usage: node scripts/verify/vercel-production-readiness.mjs [options]

Checks Vercel Production readiness for admin, donor, and missionary without
printing secret values.

Options:
  --scope <team>    Vercel team scope. Default: ${DEFAULT_SCOPE}
  --commit <sha>    Expected production commit. Default: current HEAD
  --skip-health     Skip live /api/health checks
  -h, --help        Show this help
`);
}

function readCurrentCommit() {
  return run("git", ["rev-parse", "HEAD"]).trim();
}

function readLocalVercelConfig(project) {
  const configPath = path.resolve(project.vercelConfigPath);

  return parseJson(readFileSync(configPath, "utf-8"), {});
}

function readProjectDetails(project, scope) {
  const output = run("vercel", [
    "api",
    `/v10/projects/${project.project}`,
    "--scope",
    scope,
    "--raw",
  ]);

  return parseVercelProjectDetails(output);
}

function withLinkedProject(project, scope, fn) {
  const cwd = mkdtempSync(
    path.join(os.tmpdir(), `asym-vercel-${project.key}-`),
  );

  writeFileSync(path.join(cwd, ".gitignore"), ".vercel\n", "utf-8");

  try {
    run(
      "vercel",
      ["link", "--yes", "--project", project.project, "--scope", scope],
      {
        cwd,
      },
    );

    return fn(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function readProductionEnv(project, scope) {
  return withLinkedProject(project, scope, (cwd) => {
    const listOutput = run(
      "vercel",
      [
        "env",
        "ls",
        "production",
        "--cwd",
        cwd,
        "--scope",
        scope,
        "--format=json",
      ],
      { cwd },
    );

    const { keys: envKeys, types: envTypes } = resolveProductionEnv(listOutput);
    const envPath = path.join(cwd, ".env.production.local");
    run(
      "vercel",
      [
        "env",
        "pull",
        envPath,
        "--environment=production",
        "--yes",
        "--cwd",
        cwd,
        "--scope",
        scope,
      ],
      { cwd },
    );

    return {
      envKeys,
      envTypes,
      envValues: parseDotEnv(readFileSync(envPath, "utf-8")),
    };
  });
}

function readDeployments(project, scope) {
  const output = run("vercel", [
    "list",
    project.project,
    "--scope",
    scope,
    "--format=json",
  ]);

  return parseVercelDeployments(output);
}

export async function readHealth(
  project,
  skipHealth,
  paths = false,
  env = process.env,
  request = fetch,
) {
  if (skipHealth) {
    return null;
  }

  const url = paths
    ? new URL(
        APP_BASE_PATHS[project.key] + MIGRATION_HEALTH_PATH,
        project.healthUrl,
      ).href
    : project.healthUrl;

  const bypass = paths && env[BYPASS_SECRETS[project.key]];
  const startedAt = Date.now();

  try {
    const response = await request(url, {
      cache: "no-store",
      redirect: "error",
      headers: bypass ? { "x-vercel-protection-bypass": bypass } : {},
    });

    const text = await response.text();
    const body = parseJson(text, null);

    const observability =
      body && typeof body === "object" ? body.observability : null;

    const release = paths ? body?.release : observability?.release;

    return {
      url,
      status: response.status,
      latencyMs: Date.now() - startedAt,
      bodyStatus:
        body && typeof body.status === "string" ? body.status : undefined,
      supabaseCheck:
        body &&
        typeof body.checks === "object" &&
        typeof body.checks?.supabase === "string"
          ? body.checks.supabase
          : undefined,
      surface:
        observability && typeof observability.surface === "string"
          ? observability.surface
          : undefined,
      releaseCommit:
        release && typeof release.commit === "string"
          ? release.commit
          : undefined,
      releaseRef:
        release && typeof release.ref === "string" ? release.ref : undefined,
      releaseEnvironment:
        release && typeof release.environment === "string"
          ? release.environment
          : undefined,
      serveUnderPaths:
        paths && typeof release?.serveUnderPaths === "boolean"
          ? release.serveUnderPaths
          : undefined,
    };
  } catch (error) {
    return {
      url,
      status: 0,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();

    return;
  }

  const requestedPaths = pathMode(process.env);
  const commit = args.commit ?? readCurrentCommit();
  const reports = [];

  for (const project of PROJECTS) {
    const projectDetails = readProjectDetails(project, args.scope);
    const vercelConfig = readLocalVercelConfig(project);

    const { envKeys, envTypes, envValues } = readProductionEnv(
      project,
      args.scope,
    );

    const deployments = readDeployments(project, args.scope);

    const health = await readHealth(
      project,
      args.skipHealth,
      pathMode(envValues) || requestedPaths,
    );

    reports.push(
      summarizeProjectReadiness({
        project,
        requestedPaths,
        envKeys,
        envTypes,
        envValues,
        deployments,
        commit,
        health,
        productionBranch: projectDetails.productionBranch,
        productionGitDeployments: isBranchDeploymentEnabled(
          vercelConfig,
          projectDetails.productionBranch,
        ),
      }),
    );
  }

  console.log(formatReadinessReport({ commit, reports }));

  if (readinessExitCode(reports) !== 0) {
    process.exitCode = 1;
  }
}

const isDirectRun = invokedDirectly(import.meta.url);

if (isDirectRun) {
  await main();
}
