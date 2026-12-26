import { z } from "zod";

import { dispatchWorkflowEvent } from "../../workflows/dispatch";
import { workflowDispatchEventId } from "../../workflows/ledger";

export const dispatchRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  workflow_name: z.string(),
  subject_type: z.string(),
  subject_id: z.string(),
  idempotency_key: z.string(),
  status: z.string(),
  context: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.null()]),
    )
    .nullable(),
});

export type DispatchRow = z.infer<typeof dispatchRowSchema>;

export async function dispatchInbound(row: DispatchRow) {
  let dispatched: boolean;

  try {
    const result = await dispatchWorkflowEvent({
      name: row.workflow_name,
      dedupeId: workflowDispatchEventId(row.workflow_name, row.id),
      envelope: {
        tenantId: row.tenant_id,
        workflowName: row.workflow_name,
        schemaVersion: 1,
        subject: { type: row.subject_type, id: row.subject_id },
        dispatchRequestId: row.id,
        context: row.context ?? {},
      },
    });

    dispatched = result.dispatched;
  } catch {
    dispatched = false;
  }

  return {
    dispatched,
    errorCode: dispatched ? null : "workflow_dispatch_failed",
    errorMessage: dispatched ? null : "workflow dispatch failed",
  };
}
