/**
 * Canonical Vercel deployment-environment model for this repo.
 *
 * Ground truth:
 * - Production deployments report VERCEL_TARGET_ENV="production" and
 *   VERCEL_ENV="production".
 * - The hosted develop branch uses the Vercel custom environment
 *   "core-development", so it reports VERCEL_TARGET_ENV="core-development"
 *   and VERCEL_ENV="preview".
 * - Ordinary previews report VERCEL_TARGET_ENV="preview" and
 *   VERCEL_ENV="preview".
 * - Vercel reserves "development" for its built-in local target. It is not a
 *   hosted develop deployment, so local vercel dev is intentionally not
 *   protected and must not require hosted deployment secrets.
 *
 * Protected deployments are production plus the hosted protected
 * non-production target(s). The retained "staging" entry is a legacy alias for
 * old Vercel deployments that still serve from staging-* aliases. Remove that
 * single entry after those aliases are retired or repointed and no deployment
 * reports VERCEL_TARGET_ENV="staging".
 */

export type DeploymentEnvironmentInput = {
  VERCEL_ENV?: null | string;
  VERCEL_TARGET_ENV?: null | string;
};

export type DeploymentEnvironmentLabel =
  | "production"
  | "core-development"
  | "preview"
  | "development"
  | "staging"
  | "local";

const knownDeploymentEnvironments = new Map<string, DeploymentEnvironmentLabel>(
  [
    ["production", "production"],
    ["core-development", "core-development"],
    ["preview", "preview"],
    ["development", "development"],
    ["staging", "staging"],
  ],
);

export const PROTECTED_TARGET_ENVIRONMENTS: ReadonlySet<string> = new Set([
  "production",
  "core-development",
  "staging",
]);

export type PublicVercelClientSignalsInput = {
  NEXT_PUBLIC_VERCEL_ENV?: null | string;
  NEXT_PUBLIC_VERCEL_TARGET_ENV?: null | string;
  VERCEL_ENV?: null | string;
  VERCEL_TARGET_ENV?: null | string;
};

export function normalizeDeploymentEnvironmentName(
  value: null | string | undefined,
) {
  return value?.trim().toLowerCase() ?? "";
}

/** Prefer explicit NEXT_PUBLIC_*; fall back to server Vercel vars at build time. */
export function resolvePublicVercelClientSignals(
  env: PublicVercelClientSignalsInput,
) {
  const publicEnv = normalizeDeploymentEnvironmentName(
    env.NEXT_PUBLIC_VERCEL_ENV,
  );

  const publicTarget = normalizeDeploymentEnvironmentName(
    env.NEXT_PUBLIC_VERCEL_TARGET_ENV,
  );

  const serverEnv = normalizeDeploymentEnvironmentName(env.VERCEL_ENV);

  const serverTarget = normalizeDeploymentEnvironmentName(
    env.VERCEL_TARGET_ENV,
  );

  return {
    NEXT_PUBLIC_VERCEL_ENV: publicEnv || serverEnv || undefined,
    NEXT_PUBLIC_VERCEL_TARGET_ENV: publicTarget || serverTarget || undefined,
  };
}

export function isProductionDeployment(env: DeploymentEnvironmentInput) {
  const targetEnv = normalizeDeploymentEnvironmentName(env.VERCEL_TARGET_ENV);
  const vercelEnv = normalizeDeploymentEnvironmentName(env.VERCEL_ENV);

  return targetEnv === "production" || vercelEnv === "production";
}

export function isProtectedDeployment(env: DeploymentEnvironmentInput) {
  const targetEnv = normalizeDeploymentEnvironmentName(env.VERCEL_TARGET_ENV);

  return (
    normalizeDeploymentEnvironmentName(env.VERCEL_ENV) === "production" ||
    PROTECTED_TARGET_ENVIRONMENTS.has(targetEnv)
  );
}

export function isProtectedNonProductionDeployment(
  env: DeploymentEnvironmentInput,
) {
  return isProtectedDeployment(env) && !isProductionDeployment(env);
}

export function resolveDeploymentEnvironment(
  env: DeploymentEnvironmentInput,
): DeploymentEnvironmentLabel {
  const targetEnv = knownDeploymentEnvironments.get(
    normalizeDeploymentEnvironmentName(env.VERCEL_TARGET_ENV),
  );

  if (targetEnv !== undefined) {
    return targetEnv;
  }

  const vercelEnv = knownDeploymentEnvironments.get(
    normalizeDeploymentEnvironmentName(env.VERCEL_ENV),
  );

  if (vercelEnv !== undefined) {
    return vercelEnv;
  }

  return "local";
}
