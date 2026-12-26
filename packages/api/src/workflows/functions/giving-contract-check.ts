import {
  captureMessage,
  captureWithoutRequest,
} from "@asym/lib/monitoring/sentry";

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

type FailedRun = ContractRun | { failed: string };

async function finished(run: () => Promise<ContractRun>): Promise<FailedRun> {
  try {
    return await run();
  } catch {
    return { failed: "run_stopped" };
  }
}

function reportFailedRun(result: FailedRun, capture: typeof captureMessage) {
  const { failed } = result;

  const counts =
    "due" in result
      ? {
          due: result.due,
          left: result.left,
          faults: result.faults.length,
          errors: result.errors.length,
          rules: [...new Set(result.faults.flatMap(({ broken }) => broken))],
        }
      : {};

  const codes =
    "due" in result
      ? new Set([
          ...result.errors.map(({ code }) => code),
          ...(result.dueError ? [result.dueError] : []),
        ])
      : [];

  console.error("[giving-contract-check] run_failed", {
    failed,
    ...counts,
    codes: [...codes],
  });

  try {
    captureWithoutRequest(() => {
      capture("Giving contract check failed", "error", counts);
    });
  } catch {
    console.error("[giving-contract-check] alarm_unavailable");
  }
}

export async function runContractTick(
  run: () => Promise<ContractRun> = runWithAdminClient,
  at = Date.now(),
  capture = captureMessage,
) {
  const result = await finished(run);

  if (!result.failed) {
    return result;
  }

  reportFailedRun(result, capture);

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
