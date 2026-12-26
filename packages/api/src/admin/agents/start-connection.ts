import "server-only";

import { z } from "zod";

import type { ConnectionRequest } from "./answers";
import {
  AGENTS_CAPABILITY,
  agentRefused,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import {
  ASYM_CLIENT,
  parseAuthorizeRequest,
  readClientDocument,
} from "../../agent-access";
import type { AuthorizeRequest } from "../../agent-access";
import { agentConnectionsIssuer } from "../../agent-access/connections-open";
import { withOperation } from "../../shared/with-operation";

const bodySchema = z.strictObject({
  requestId: z.uuid(),
  query: z.string().max(8192),
});

const startedSchema = z.object({
  request_id: z.uuid(),
  is_open: z.boolean(),
  expires_at: z.string(),
  client_host: z.string(),
  client_name: z.string().nullable(),
  capabilities_asked: z.array(z.string()).nullable(),
  address: z.string(),
  legal_entities: z.array(z.object({ id: z.uuid(), name: z.string() })),
});

const namedSchema = z.object({ client_name: z.string() });

const THIS_COMPUTER = new Set(["127.0.0.1", "[::1]", "localhost"]);

function destinationOf(redirectUri: string): ConnectionRequest["goesTo"] {
  const { protocol, hostname, host } = new URL(redirectUri);

  return protocol === "http:" && THIS_COMPUTER.has(hostname)
    ? { kind: "this_computer" }
    : { kind: "website", host };
}

async function readName(
  asked: AuthorizeRequest,
  readDocument: typeof readClientDocument,
): Promise<string> {
  if (asked.clientId === ASYM_CLIENT.clientId) {
    return ASYM_CLIENT.name;
  }

  const document = await readDocument(asked);

  if (!document.ok) {
    throw agentRefused("AGENT_PROGRAM_UNREADABLE");
  }

  return document.client.name;
}

export const createStartConnection = ({
  readDocument = readClientDocument,
} = {}) =>
  withOperation(
    async ({ auth, request, sessionClient }) => {
      const { requestId, query } = await readBody(request, bodySchema);

      if (agentConnectionsIssuer() === null) {
        throw agentRefused("AGENT_CONNECTIONS_OFF");
      }

      const parsed = parseAuthorizeRequest(query);

      if (!parsed.ok) {
        throw agentRefused("AGENT_REQUEST_INVALID");
      }

      const { asked } = parsed;

      const started = databaseAnswer(
        startedSchema,
        await sessionClient.rpc("start_agent_connection", {
          p_tenant_id: auth.tenantId,
          p_request_id: requestId,
          p_client_id: asked.clientId,
          p_redirect_uri: asked.redirectUri,
          p_state: asked.state,
          p_challenge: asked.challenge,
          p_capabilities:
            asked.capabilities.length > 0 ? asked.capabilities : null,
          p_address: asked.host,
        }),
      );

      let name = started.client_name;

      if (name === null && started.is_open) {
        const checked = databaseAnswer(
          namedSchema,
          await sessionClient.rpc("check_agent_client", {
            p_tenant_id: auth.tenantId,
            p_request_id: requestId,
            p_client_name: await readName(asked, readDocument),
          }),
        );

        name = checked.client_name;
      }

      return answered<ConnectionRequest>({
        requestId: started.request_id,
        isOpen: started.is_open,
        expiresAt: started.expires_at,
        program: {
          clientId: asked.clientId,
          host: started.client_host,
          name,
        },
        goesTo: destinationOf(asked.redirectUri),
        address: started.address,
        capabilitiesAsked: started.capabilities_asked,
        legalEntities: started.legal_entities,
      });
    },
    { capability: AGENTS_CAPABILITY },
  );

export const POST = createStartConnection();
