import {
  ADMIN_SURFACE,
  defineBoneyardConfig,
  resolveSurfaceBaseUrl,
} from "./tests/e2e/playwright-shared";

export { shouldReuseExistingServer } from "./tests/e2e/playwright-shared";

export function resolveAdminBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return resolveSurfaceBaseUrl(ADMIN_SURFACE, env);
}

export default defineBoneyardConfig(ADMIN_SURFACE);
