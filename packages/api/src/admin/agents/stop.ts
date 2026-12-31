import "server-only";

import { z } from "zod";

import { agentStoppedSchema } from "./answers";
import type { AgentStopped } from "./answers";
import {
  AGENTS_CAPABILITY,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import { withOperation } from "../../shared/with-operation";

const bodySchema = z.strictObject({
  agentId: z.guid(),
  reason: z.string().trim().max(500).nullable(),
});

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { agentId, reason } = await readBody(request, bodySchema);

    return answered<AgentStopped>(
      databaseAnswer(
        agentStoppedSchema,
        await sessionClient.rpc("stop_agent", {
          p_tenant_id: auth.tenantId,
          p_agent_id: agentId,
          p_reason: reason || null,
        }),
      ),
    );
  },
  { capability: AGENTS_CAPABILITY },
);
