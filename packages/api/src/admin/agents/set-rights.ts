import "server-only";

import { z } from "zod";

import type { AgentSaved } from "./answers";
import {
  AGENTS_CAPABILITY,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import { givenRightsSchema, savedSchema } from "./rights";
import { withOperation } from "../../shared/with-operation";

const bodySchema = givenRightsSchema.extend({
  updatedAt: z.iso.datetime({ offset: true }),
});

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = await readBody(request, bodySchema);

    const saved = databaseAnswer(
      savedSchema,
      await sessionClient.rpc("set_agent_rights", {
        p_tenant_id: auth.tenantId,
        p_agent_id: body.agentId,
        p_capabilities: body.capabilities,
        p_expires_at: body.expiresAt,
        p_expected_updated_at: body.updatedAt,
      }),
    );

    return answered<AgentSaved>({
      agentId: saved.agent_id,
      changed: saved.changed,
    });
  },
  { capability: AGENTS_CAPABILITY, freshProof: true },
);
