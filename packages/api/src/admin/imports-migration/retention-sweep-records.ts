import type { RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { answered } from "./import-job-records";
import type { Anchor } from "./import-job-records";

const count = z.int().nonnegative();

const endedSchema = z.object({
  outcome: z.literal("ended"),
  tenant_id: z.guid(),
});

const artifactSchema = z.object({
  source: z.string(),
  artifact_id: z.guid(),
});

const pageSchema = z.discriminatedUnion("outcome", [
  endedSchema,
  z.object({
    outcome: z.literal("reported"),
    tenant_id: z.guid(),
    seen: count,
    due: count,
    kept: count,
    delete: z.array(artifactSchema),
    last_page: z.boolean(),
  }),
]);

const deletionSchema = z.object({
  outcome: z.enum(["ended", "kept", "more", "deleted"]),
  tenant_id: z.guid(),
});

const finishSchema = z.discriminatedUnion("outcome", [
  endedSchema,
  z.object({
    outcome: z.literal("finished"),
    tenant_id: z.guid(),
    seen: count,
    due: count,
    kept: count,
    deleted: count,
    failed: count,
  }),
]);

export type SweepArtifact = z.output<typeof artifactSchema>;

export function openSweepRecords(
  client: RpcClient,
  {
    tenantId,
    dispatchRequestId,
    fencingToken,
  }: Anchor & { readonly fencingToken: number },
) {
  const anchor = {
    p_dispatch_request_id: dispatchRequestId,
    p_fencing_token: fencingToken,
  };

  return {
    reportPage: async () =>
      answered(
        pageSchema,
        await client.rpc(
          "report_import_sweep_page",
          rpcArgs("report_import_sweep_page", anchor),
        ),
        tenantId,
      ),

    deletePiece: async (
      { source, artifact_id: artifactId }: SweepArtifact,
      rows: number,
    ) =>
      answered(
        deletionSchema,
        await client.rpc(
          "delete_import_sweep_artifact",
          rpcArgs("delete_import_sweep_artifact", {
            ...anchor,
            p_source: source,
            p_artifact_id: artifactId,
            p_piece: rows,
          }),
        ),
        tenantId,
      ),

    finish: async () =>
      answered(
        finishSchema,
        await client.rpc(
          "finish_import_sweep",
          rpcArgs("finish_import_sweep", anchor),
        ),
        tenantId,
      ),
  };
}
