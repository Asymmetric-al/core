import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import type { HeldRowExpiryClient } from "./ledger-client";

const ROWS_AT_ONCE = 1000;
const BATCHES = 100;

const answerSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("unknown_anchor") }),
  z.object({ outcome: z.literal("nothing_due"), tenant_id: z.guid() }),
  z.object({
    outcome: z.literal("expired"),
    tenant_id: z.guid(),
    rows: z.int().nonnegative(),
  }),
]);

export async function expireHeldRows(
  client: HeldRowExpiryClient,
  {
    tenantId,
    requestId,
  }: { readonly tenantId: string; readonly requestId: string },
  {
    rowsAtOnce = ROWS_AT_ONCE,
    batches = BATCHES,
  }: { readonly rowsAtOnce?: number; readonly batches?: number } = {},
): Promise<{ readonly expired: number; readonly finished: boolean }> {
  let expired = 0;

  for (let batch = 0; batch < batches; batch += 1) {
    const { data, error } = await client.rpc(
      "expire_held_import_rows",
      rpcArgs("expire_held_import_rows", {
        p_expected_tenant_id: tenantId,
        p_dispatch_request_id: requestId,
        p_limit: rowsAtOnce,
      }),
    );

    if (error) {
      throw new Error("held_row_expiry_failed");
    }

    const answer = answerSchema.parse(data);

    if (answer.outcome === "unknown_anchor" || answer.tenant_id !== tenantId) {
      throw new Error("held_row_expiry_failed");
    }

    if (answer.outcome === "nothing_due") {
      return { expired, finished: true };
    }

    expired += answer.rows;
  }

  return { expired, finished: false };
}
