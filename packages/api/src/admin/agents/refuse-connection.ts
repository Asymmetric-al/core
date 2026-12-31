import "server-only";

import { z } from "zod";

import type { ConnectionDecision } from "./answers";
import {
  AGENTS_CAPABILITY,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import { answerAddress } from "../../agent-access";
import { coreSurfaceOrigin } from "../../shared/core-surface-origin";
import { withOperation } from "../../shared/with-operation";

const bodySchema = z.strictObject({ requestId: z.guid() });

const refusedSchema = z.object({
  redirect_uri: z.string().nullable(),
  state: z.string().nullable(),
});

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { requestId } = await readBody(request, bodySchema);

    const { redirect_uri: redirectUri, state } = databaseAnswer(
      refusedSchema,
      await sessionClient.rpc("refuse_agent_connection", {
        p_tenant_id: auth.tenantId,
        p_request_id: requestId,
      }),
    );

    const iss = coreSurfaceOrigin("admin");

    return answered<ConnectionDecision>({
      location:
        redirectUri !== null && iss !== null
          ? answerAddress(redirectUri, { state, iss, error: "access_denied" })
          : null,
    });
  },
  { capability: AGENTS_CAPABILITY },
);
