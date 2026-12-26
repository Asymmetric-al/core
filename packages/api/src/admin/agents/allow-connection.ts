import "server-only";

import { z } from "zod";

import type { ConnectionDecision } from "./answers";
import {
  AGENTS_CAPABILITY,
  agentRefused,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import { answerAddress, makeSecret } from "../../agent-access";
import { agentConnectionsIssuer } from "../../agent-access/connections-open";
import { withOperation } from "../../shared/with-operation";

const bodySchema = z.strictObject({
  requestId: z.uuid(),
  agentId: z.uuid(),
  legalEntityId: z.uuid(),
  capabilities: z.array(z.string().max(100)).min(1).max(50),
});

const allowedSchema = z.object({
  redirect_uri: z.string(),
  state: z.string().nullable(),
});

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = await readBody(request, bodySchema);
    const iss = agentConnectionsIssuer();

    if (iss === null) {
      throw agentRefused("AGENT_CONNECTIONS_OFF");
    }

    const code = makeSecret("code");

    const { redirect_uri: redirectUri, state } = databaseAnswer(
      allowedSchema,
      await sessionClient.rpc("allow_agent_connection", {
        p_tenant_id: auth.tenantId,
        p_request_id: body.requestId,
        p_agent_id: body.agentId,
        p_legal_entity_id: body.legalEntityId,
        p_capabilities: body.capabilities,
        p_code_digest: `\\x${code.digest.toString("hex")}`,
      }),
    );

    return answered<ConnectionDecision>({
      location: answerAddress(redirectUri, { state, iss, code: code.value }),
    });
  },
  { capability: AGENTS_CAPABILITY, freshProof: true },
);
