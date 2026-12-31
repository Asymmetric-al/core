import { scanDue, scanEnabled } from "../../identity/dedupe";
import type { ScanStore, Step } from "../../identity/dedupe";
import { requireWorkflowAdminClient } from "../admin-client";
import { DUPLICATE_SCAN_EVENT } from "../events";
import { inngest } from "../inngest/client";

function openStore(): ScanStore {
  const client = requireWorkflowAdminClient("duplicate_scan");

  return {
    due: async (limit) =>
      await client.rpc("crm_duplicate_scans_due", { p_limit: limit }),
    next: async (id, limit) =>
      await client.rpc("scan_crm_duplicates", {
        p_scan_id: id,
        p_limit: limit,
      }),
  };
}

export async function runDuplicateScan(
  step: Step,
  open = openStore,
  enabled = scanEnabled(),
) {
  if (!enabled) {
    return { disabled: true };
  }

  return await scanDue(step, open());
}

export const duplicateScan = inngest.createFunction(
  {
    id: "crm-duplicate-scan",
    triggers: [{ cron: "23 3 * * *" }, { event: DUPLICATE_SCAN_EVENT }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async ({ step }) =>
    await runDuplicateScan(async (name, work) => await step.run(name, work)),
);
