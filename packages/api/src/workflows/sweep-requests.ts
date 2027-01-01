import { rpcArgs } from "@asym/database/types";
import type { captureError } from "@asym/lib/monitoring/sentry";
import { z } from "zod";

import type { requireWorkflowAdminClient } from "./admin-client";
import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
} from "./ledger";
import type { RequestWorkflowDispatchDeps } from "./ledger";
import { reportFailureCode } from "./report-failure";

const MINISTRIES_PER_SCAN = 100;
const SENT_AT_ONCE = 5;

export const reportSweepRequestFailure = (
  capture?: typeof captureError,
): void => {
  reportFailureCode("imports-migration", "sweep_request_failed", capture);
};

export async function requestImportSweeps(deps: {
  readonly client: ReturnType<typeof requireWorkflowAdminClient>;
  readonly dispatcher?: RequestWorkflowDispatchDeps["dispatcher"];
}): Promise<{ readonly requested: number; readonly failed: number }> {
  const { data, error } = await deps.client.rpc(
    "request_import_sweeps",
    rpcArgs("request_import_sweeps", { p_limit: MINISTRIES_PER_SCAN }),
  );

  if (error) {
    throw new Error("import_sweep_request_failed");
  }

  const requests = z
    .array(workflowDispatchRequestRowSchema)
    .parse(data)
    .map(mapWorkflowDispatchRequestRow);

  let failed = 0;

  for (let start = 0; start < requests.length; start += SENT_AT_ONCE) {
    const sent = await Promise.allSettled(
      requests
        .slice(start, start + SENT_AT_ONCE)
        .map(async (request) => await dispatchLedgerRequest(deps, request)),
    );

    failed += sent.filter(
      (result) =>
        result.status === "rejected" || result.value.outcome === "failed",
    ).length;
  }

  return { requested: requests.length, failed };
}
