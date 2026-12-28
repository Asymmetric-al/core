import { rpcArgs } from "@asym/database/types";
import {
  captureError,
  captureWithoutRequest,
} from "@asym/lib/monitoring/sentry";
import { z } from "zod";

import {
  importFailure,
  signalImportFailure,
} from "../admin/imports-migration/telemetry";
import type { TelemetryPorts } from "../admin/imports-migration/telemetry";
import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
} from "./ledger";
import type { RequestWorkflowDispatchDeps } from "./ledger";
import type { WaitingImportClient } from "./ledger-client";

const MINISTRIES_PER_SCAN = 100;
const ASKED_AT_ONCE = 5;

interface WaitingImportDeps {
  readonly telemetry?: TelemetryPorts;
  readonly client: WaitingImportClient;
  readonly dispatcher?: RequestWorkflowDispatchDeps["dispatcher"];
}

const startSchema = z.object({ tenant_id: z.guid(), request_id: z.guid() });

const answerSchema = z.object({
  outcome: z.enum(["requested", "nothing_to_request", "not_found"]),
  request: workflowDispatchRequestRowSchema.optional(),
  tenant_id: z.guid().optional(),
  failure: importFailure.optional(),
});

export function reportWaitingImportFailure(capture = captureError): void {
  console.error("[imports-migration] waiting_import_request_failed");

  try {
    captureWithoutRequest(() => {
      capture(new Error("waiting_import_request_failed"));
    });
  } catch {
    console.error("[imports-migration] error_tracker_unavailable");
  }
}

async function requestAgain(
  deps: WaitingImportDeps,
  start: z.output<typeof startSchema>,
): Promise<"requested" | "nothing_to_request" | "failed"> {
  const { data, error } = await deps.client.rpc(
    "request_waiting_import",
    rpcArgs("request_waiting_import", {
      p_expected_tenant_id: start.tenant_id,
      p_dispatch_request_id: start.request_id,
    }),
  );

  if (error) {
    throw new Error("waiting_import_request_failed");
  }

  const { request, tenant_id: tenantId, failure } = answerSchema.parse(data);

  if (failure !== undefined && tenantId !== undefined) {
    signalImportFailure(
      deps.telemetry,
      tenantId,
      failure.import_id,
      failure.code,
    );
  }

  if (request === undefined) {
    return "nothing_to_request";
  }

  const { outcome } = await dispatchLedgerRequest(
    deps,
    mapWorkflowDispatchRequestRow(request),
  );

  return outcome === "failed" ? "failed" : "requested";
}

export async function requestWaitingImports(
  deps: WaitingImportDeps,
  limit = MINISTRIES_PER_SCAN,
): Promise<{ readonly requested: number; readonly failed: number }> {
  const { data, error } = await deps.client.rpc(
    "list_given_up_import_starts",
    rpcArgs("list_given_up_import_starts", { p_limit: limit }),
  );

  if (error) {
    throw new Error("waiting_import_request_failed");
  }

  const givenUp = z.array(startSchema).parse(data);
  const outcomes: string[] = [];

  for (let start = 0; start < givenUp.length; start += ASKED_AT_ONCE) {
    const asked = await Promise.allSettled(
      givenUp
        .slice(start, start + ASKED_AT_ONCE)
        .map(async (given) => await requestAgain(deps, given)),
    );

    outcomes.push(
      ...asked.map((result) =>
        result.status === "rejected" ? "failed" : result.value,
      ),
    );
  }

  return {
    requested: outcomes.filter((outcome) => outcome === "requested").length,
    failed: outcomes.filter((outcome) => outcome === "failed").length,
  };
}
