import "server-only";

import { z } from "zod";

import { programEndedSchema } from "./answers";
import type { ProgramEnded } from "./answers";
import {
  AGENTS_CAPABILITY,
  answered,
  databaseAnswer,
  readBody,
} from "./command";
import { withOperation } from "../../shared/with-operation";

const bodySchema = z.strictObject({ clientId: z.string().min(1).max(2048) });

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { clientId } = await readBody(request, bodySchema);

    return answered<ProgramEnded>(
      databaseAnswer(
        programEndedSchema,
        await sessionClient.rpc("end_program_connections", {
          p_tenant_id: auth.tenantId,
          p_client_id: clientId,
        }),
      ),
    );
  },
  { capability: AGENTS_CAPABILITY },
);
