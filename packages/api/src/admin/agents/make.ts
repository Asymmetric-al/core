import "server-only";

import { z } from "zod";

import type { AgentSaved } from "./answers";
import {
  AGENTS_CAPABILITY,
  agentRefused,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import { givenRightsSchema, savedSchema } from "./rights";
import { agentConnectionsIssuer } from "../../agent-access/connections-open";
import { withOperation } from "../../shared/with-operation";

const bodySchema = givenRightsSchema.extend({ name: z.string().max(500) });

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = await readBody(request, bodySchema);

    if (agentConnectionsIssuer() === null) {
      throw agentRefused("AGENT_CONNECTIONS_OFF");
    }

    const made = databaseAnswer(
      savedSchema,
      await sessionClient.rpc("make_agent", {
        p_tenant_id: auth.tenantId,
        p_agent_id: body.agentId,
        p_name: body.name,
        p_capabilities: body.capabilities,
        p_expires_at: body.expiresAt,
      }),
    );

    return answered<AgentSaved>({
      agentId: made.agent_id,
      changed: made.changed,
    });
  },
  { capability: AGENTS_CAPABILITY, freshProof: true },
);
