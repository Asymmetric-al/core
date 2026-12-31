import "server-only";

import { AGENT_ENDPOINT_PATH } from "@asym/auth/agent-paths";

import { NOTHING_HERE, agentAddress } from "./address";
import { AGENT_SCOPES } from "./tools";

const metadataFor = (path: string) => (request: Request) => {
  const address = agentAddress(request);

  return address === null
    ? NOTHING_HERE()
    : Response.json(
        {
          resource: `https://${address.host}${path}`,
          authorization_servers: [address.issuer],
          scopes_supported: AGENT_SCOPES,
          bearer_methods_supported: ["header"],
          resource_name: "Asym",
        },
        { headers: { "Cache-Control": "no-store" } },
      );
};

export const siteMetadata = metadataFor("/");

export const endpointMetadata = metadataFor(AGENT_ENDPOINT_PATH);
