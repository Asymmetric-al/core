export const AGENT_ENDPOINT_PATH = "/api/mcp";

const RESOURCE_METADATA_ROOT = "/.well-known/oauth-protected-resource";

export const AGENT_RESOURCE_PATHS = {
  "/": RESOURCE_METADATA_ROOT,
  [AGENT_ENDPOINT_PATH]: `${RESOURCE_METADATA_ROOT}${AGENT_ENDPOINT_PATH}`,
} as const;

const AGENT_PATHS: ReadonlySet<string> = new Set([
  AGENT_ENDPOINT_PATH,
  ...Object.values(AGENT_RESOURCE_PATHS),
]);

export const isAgentPath = (pathname: string): boolean =>
  AGENT_PATHS.has(pathname);
