import { AGENT_CAPABILITIES } from "@asym/auth/capabilities";

import { serverMetadata } from "../agent-access";
import { agentConnectionsIssuer } from "../agent-access/connections-open";
import { refuseUnlessCoreName } from "../auth/core-name-only";

const HEADERS = { "Cache-Control": "no-store" } as const;

export function GET(request: Request): Response {
  const refused = refuseUnlessCoreName(request);

  if (refused) {
    return refused;
  }

  const issuer = agentConnectionsIssuer();

  return issuer === null
    ? new Response(null, { status: 404, headers: HEADERS })
    : Response.json(serverMetadata(issuer, AGENT_CAPABILITIES), {
        headers: HEADERS,
      });
}
