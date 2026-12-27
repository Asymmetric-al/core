import { dispatchWorkflowEvent } from "../../../workflows/dispatch";
import { IMPORT_RUN_EVENT } from "../../../workflows/events";

import type { ImportPostRequest, Status } from "./contract";

export async function requestImportRun(
  tenantId: string,
  method: ImportPostRequest["method"],
  { batch_id, state, cursor }: Status,
) {
  const { dispatched } = await dispatchWorkflowEvent({
    name: IMPORT_RUN_EVENT,
    envelope: {
      tenantId,
      workflowName: IMPORT_RUN_EVENT,
      schemaVersion: 1,
      subject: { type: "import_batch", id: batch_id },
    },
    dedupeId: `${IMPORT_RUN_EVENT}:${batch_id}:${method}:${state}:${cursor}`,
  });

  if (!dispatched) {
    console.error("[imports] run_not_requested");
  }
}
