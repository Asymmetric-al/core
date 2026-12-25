import { checkPostedGifts } from "../../giving/posted-gifts-contract";
import type { ContractRun } from "../../giving/posted-gifts-contract";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

const HOUR_MS = 60 * 60 * 1000;

async function runWithAdminClient() {
  const client = requireWorkflowAdminClient("giving_contract_check");

  return await checkPostedGifts({
    due: async (limit, signal) =>
      await client
        .rpc("posted_gifts_contract_due", { p_limit: limit })
        .abortSignal(signal),
    check: async (legalEntityId, signal) =>
      await client
        .rpc("check_posted_gifts_contract", {
          p_legal_entity_id: legalEntityId,
        })
        .abortSignal(signal),
  });
}

async function finished(run: () => Promise<ContractRun>) {
  try {
    return await run();
  } catch (error) {
    return {
      failed: `run_stopped ${error instanceof Error ? error.name : "unknown"}`,
    };
  }
}

export async function runContractTick(
  run: () => Promise<ContractRun> = runWithAdminClient,
  at = Date.now(),
) {
  const result = await finished(run);

  if (!result.failed) {
    return result;
  }

  console.error("[giving-contract-check] run_failed", result);

  if (Math.floor(at / HOUR_MS) % 2 === 0) {
    throw new Error(`giving_contract_check ${result.failed}`);
  }

  return result;
}

export const givingContractCheck = inngest.createFunction(
  {
    id: "giving-contract-check",
    triggers: [{ cron: "17 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async ({ event }) => await runContractTick(runWithAdminClient, event.ts),
);
