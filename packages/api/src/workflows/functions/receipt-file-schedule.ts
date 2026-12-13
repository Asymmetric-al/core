import {
  receiptFileJobClient,
  resolveProductionReceiptRenderer,
  runReceiptFileJob,
} from "../../receipt-files/render-job";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

async function runWithAdminClient() {
  const client = requireWorkflowAdminClient("receipt_file_schedule");

  return runReceiptFileJob({
    client: receiptFileJobClient(client),
    resolveRenderer: () => resolveProductionReceiptRenderer(),
  });
}

export async function receiptFileScheduleHandler(
  run: () => Promise<unknown> = runWithAdminClient,
) {
  return run();
}

export const receiptFileSchedule = inngest.createFunction(
  {
    id: "receipt-file-schedule",
    triggers: [{ cron: "*/30 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async () => receiptFileScheduleHandler(),
);
