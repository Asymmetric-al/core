import "server-only";

import { z } from "zod";

import { agentsStoppedSchema } from "./answers";
import type { AgentsStopped } from "./answers";
import {
  AGENTS_CAPABILITY,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import { withOperation } from "../../shared/with-operation";

const bodySchema = z.strictObject({
  reason: z.string().trim().max(500).nullable(),
});

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { reason } = await readBody(request, bodySchema);

    return answered<AgentsStopped>(
      databaseAnswer(
        agentsStoppedSchema,
        await sessionClient.rpc("stop_all_agents", {
          p_tenant_id: auth.tenantId,
          p_reason: reason || null,
        }),
      ),
    );
  },
  { capability: AGENTS_CAPABILITY },
);
