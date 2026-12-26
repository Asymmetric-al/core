import * as nextEnv from "@next/env";

const { loadEnvConfig, resetEnv } = nextEnv.default ?? nextEnv;

export function loadWorkspaceEnvironment(workspaceRoot) {
  if (
    process.env.ASYM_USE_CI_ENV_DEFAULTS === "1" &&
    process.env.E2E_SUPABASE_STUB_URL
  ) {
    resetEnv();

    return;
  }

  // Next loads the app directory first. Refresh that cache from the workspace
  // while preserving variables supplied by the calling process.
  return loadEnvConfig(
    workspaceRoot,
    process.env.NODE_ENV !== "production",
    undefined,
    true,
  );
}
