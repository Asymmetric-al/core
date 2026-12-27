import "server-only";

import { z } from "zod";

import type { ConnectionEnded } from "./answers";
import {
  AGENTS_CAPABILITY,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import { withOperation } from "../../shared/with-operation";

const bodySchema = z.strictObject({ connectionId: z.guid() });

const endedSchema = z.object({
  changed: z.boolean(),
  ended_at: z.string().nullable(),
  end_cause: z.string().nullable(),
});

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { connectionId } = await readBody(request, bodySchema);

    const ended = databaseAnswer(
      endedSchema,
      await sessionClient.rpc("end_agent_connection", {
        p_tenant_id: auth.tenantId,
        p_connection_id: connectionId,
      }),
    );

    return answered<ConnectionEnded>({
      changed: ended.changed,
      endedAt: ended.ended_at,
      endCause: ended.end_cause,
    });
  },
  { capability: AGENTS_CAPABILITY },
);
