import * as nextEnv from "@next/env";

const { loadEnvConfig } = nextEnv.default ?? nextEnv;

export function loadWorkspaceEnvironment(workspaceRoot) {
  // Next loads the app directory first. Refresh that cache from the workspace
  // while preserving variables supplied by the calling process.
  return loadEnvConfig(
    workspaceRoot,
    process.env.NODE_ENV !== "production",
    undefined,
    true,
  );
}
