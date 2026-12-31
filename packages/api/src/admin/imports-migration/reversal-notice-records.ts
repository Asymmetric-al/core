import { rpcArgs } from "@asym/database/types";
import type { RpcClient } from "@asym/database/types";
import { z } from "zod";

import { anchorOf, answered } from "./import-job-records";
import type { Anchor } from "./import-job-records";

const noticeSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("found"),
    tenant_id: z.guid(),
    import_id: z.guid(),
    recipient_user_id: z.guid(),
    occurrence: z.string().min(1),
  }),
  z.object({
    outcome: z.literal("already_accepted"),
    tenant_id: z.guid(),
  }),
]);

const acknowledgedSchema = z.object({
  outcome: z.literal("accepted"),
  tenant_id: z.guid(),
});

export function openReversalNotice(
  client: RpcClient,
  anchor: Anchor & { readonly fencingToken: number },
) {
  const { tenantId, fencingToken } = anchor;
  const fence = { ...anchorOf(anchor), p_fencing_token: fencingToken };

  return {
    read: async () =>
      answered(
        noticeSchema,
        await client.rpc(
          "read_reversal_notice",
          rpcArgs("read_reversal_notice", fence),
        ),
        tenantId,
      ),

    acknowledge: async () =>
      answered(
        acknowledgedSchema,
        await client.rpc(
          "ack_reversal_notice",
          rpcArgs("ack_reversal_notice", fence),
        ),
        tenantId,
      ),
  };
}
