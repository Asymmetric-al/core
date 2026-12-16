import {
  resolveProductionReceiptRenderer,
  runReceiptFileJob,
} from "../../receipt-files/render-job";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

async function runWithAdminClient() {
  const client = requireWorkflowAdminClient("receipt_file_schedule");

  return await runReceiptFileJob({
    client,
    resolveRenderer: () => resolveProductionReceiptRenderer(),
  });
}

type ReceiptFileScheduleResult = Awaited<ReturnType<typeof runWithAdminClient>>;

export async function receiptFileScheduleHandler(
  run: () => Promise<ReceiptFileScheduleResult> = runWithAdminClient,
): Promise<ReceiptFileScheduleResult> {
  return await run();
}

export const receiptFileSchedule = inngest.createFunction(
  {
    id: "receipt-file-schedule",
    triggers: [{ cron: "*/30 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async () => await receiptFileScheduleHandler(),
);
