import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import type { ChunkWork } from "../../workflows/chunk-job";
import { answered } from "./import-job-records";
import { chunkFacts, runImportsStep, usable } from "./job-step";
import { settleStoredHold } from "./retention-ports";
import type { RetentionStorage } from "./retention-ports";
import type { TelemetryPorts } from "./telemetry";

const workSchema = z.object({
  id: z.guid(),
  file_id: z.guid(),
  action: z.enum(["apply", "remove"]),
});

const plannedSchema = z.object({
  outcome: z.literal("planned"),
  tenant_id: z.guid(),
  work: z.array(workSchema),
  last_page: z.boolean(),
});

const recordedSchema = z.object({
  outcome: z.enum(["recorded", "released"]),
  tenant_id: z.guid(),
});

type StorageWork = z.output<typeof workSchema>;

function openStorageHolds(work: ChunkWork) {
  const { client, tenantId } = work;

  const anchor = {
    p_dispatch_request_id: work.dispatchRequestId,
    p_fencing_token: work.fencingToken,
  };

  return {
    plan: async () =>
      answered(
        plannedSchema,
        await client.rpc(
          "plan_import_storage_holds",
          rpcArgs("plan_import_storage_holds", {
            ...anchor,
            p_offset: work.offset,
            p_limit: work.chunkSize,
          }),
        ),
        tenantId,
      ),

    record: async (id: string, step: "applied" | "removed") =>
      answered(
        recordedSchema,
        await client.rpc(
          "record_import_storage_hold",
          rpcArgs("record_import_storage_hold", {
            ...anchor,
            p_storage_hold_id: id,
            p_step: step,
          }),
        ),
        tenantId,
      ),
  };
}

export async function settleStorageHolds(
  work: ChunkWork,
  storage: RetentionStorage | undefined,
  telemetry?: TelemetryPorts,
): Promise<{ readonly lastPage: boolean }> {
  if (storage === undefined) {
    return { lastPage: true };
  }

  const facts = chunkFacts(work);
  const records = openStorageHolds(work);

  const settle = async (
    { id, file_id: fileId }: StorageWork,
    wanted: boolean,
  ): Promise<void> => {
    const settled = await settleStoredHold(
      storage,
      { tenantId: work.tenantId, fileId },
      { holdId: id, wanted },
    );

    if (settled === "not_confirmed") {
      return;
    }

    const answer = await runImportsStep(
      facts,
      async () => await records.record(id, wanted ? "applied" : "removed"),
      telemetry,
    ).catch(() => "failed" as const);

    if (answer === "failed") {
      return;
    }

    const { outcome } = await usable(work, answer);

    if (outcome === "released") {
      await settle({ id, file_id: fileId, action: "remove" }, false);
    }
  };

  const page = await usable(
    work,
    await runImportsStep(facts, records.plan, telemetry),
  );

  for (const item of page.work) {
    await settle(item, item.action === "apply");
    await work.renew();
  }

  return { lastPage: page.last_page };
}
