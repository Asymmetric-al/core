import {
  isOrganizationNameRequest,
  requestHost,
} from "@asym/auth/organization-name";

import { agentEndpointIssuer } from "../agent-access/connections-open";
import { normalizeDomainHost } from "../domains/host-validator";

export interface AgentAddress {
  readonly host: string;
  readonly issuer: string;
}

export function agentAddress(request: Request): AgentAddress | null {
  if (!isOrganizationNameRequest(request)) {
    return null;
  }

  const issuer = agentEndpointIssuer();
  const host = normalizeDomainHost(requestHost(request));

  return issuer !== null && host.ok ? { host: host.host, issuer } : null;
}

export const NOTHING_HERE = () =>
  new Response(null, {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
