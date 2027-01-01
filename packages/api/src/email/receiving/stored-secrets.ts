import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { z } from "zod";

import { answerOf } from "./commands";
import { storedSecretSchema } from "./sealing";
import type { StoredReceivingSecrets } from "../key-rotation";

const heldSecretsSchema = z.array(
  storedSecretSchema.extend({
    tenant_id: z.guid(),
    environment: z.string(),
    purpose: z.enum(["receiving_key", "signing_secret"]),
  }),
);

export const storedReceivingSecretsOf = (
  client: () => AdminSupabaseClient,
): StoredReceivingSecrets => ({
  async list(afterId, limit) {
    const held = answerOf(
      heldSecretsSchema,
      await client().rpc("mail_receiving_sealed", {
        p_after: afterId,
        p_limit: limit,
      }),
    );

    return held.map(({ tenant_id: tenantId, key_id: keyId, ...secret }) => ({
      ...secret,
      tenantId,
      keyId,
    }));
  },

  async replace({ tenantId, id, sealed }, next) {
    return answerOf(
      z.boolean(),
      await client().rpc("mail_receiving_reseal", {
        p_tenant_id: tenantId,
        p_id: id,
        p_expected: sealed,
        p_sealed: next.sealed,
        p_key_id: next.keyId,
      }),
    );
  },
});
