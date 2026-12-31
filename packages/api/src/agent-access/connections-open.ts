import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";

import { coreSurfaceOrigin } from "../shared/core-surface-origin";
import type { CoreSurfaceEnvironment } from "../shared/core-surface-origin";

export function agentConnectionsIssuer(
  env: CoreSurfaceEnvironment = process.env,
): string | null {
  return env.AGENT_CONNECTIONS_ENABLED === "true" && !isServeUnderPathsEnabled()
    ? coreSurfaceOrigin("admin", env)
    : null;
}

export function agentEndpointIssuer(
  env: CoreSurfaceEnvironment = process.env,
): string | null {
  const issuer = agentConnectionsIssuer({
    ...env,
    NEXT_PUBLIC_APP_URL: env.AGENT_CONNECTIONS_ISSUER,
  });

  return issuer === env.AGENT_CONNECTIONS_ISSUER ? issuer : null;
}
