import { z } from "zod";

import type {
  ChunkJob,
  ChunkJobClient,
  ChunkWork,
} from "../../workflows/chunk-job";
import { ChunkLeaseError } from "../../workflows/chunk-lease";
import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
} from "../../workflows/ledger";
import type { RequestWorkflowDispatchDeps } from "../../workflows/ledger";

const EMAILS_PER_PAGE = 50;
const LEASE_SECONDS = 300;

const pageSchema = z.object({
  requests: z.array(workflowDispatchRequestRowSchema),
  more: z.boolean(),
});

async function readOrganizationStatus(
  client: ChunkJobClient,
  tenantId: string,
) {
  const { data, error } = await client
    .from("tenants")
    .select("status")
    .eq("id", tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(`support_route_resume_failed: ${error.code}`);
  }

  return data?.status;
}

async function resumePage(work: ChunkWork) {
  const { data, error } = await work.client.rpc(
    "support_resume_route_reviews",
    {
      p_expected_tenant_id: work.tenantId,
      p_dispatch_request_id: work.dispatchRequestId,
      p_fencing_token: work.fencingToken,
      p_limit: work.chunkSize,
    },
  );

  if (error?.message === "workflow_chunk_lease_lost") {
    throw new ChunkLeaseError("lease_lost");
  }

  if (error) {
    throw new Error(`support_route_resume_failed: ${error.code}`);
  }

  return pageSchema.parse(data);
}

export function createSupportRouteResumeJob({
  dispatcher,
}: Pick<RequestWorkflowDispatchDeps, "dispatcher"> = {}): ChunkJob {
  return {
    subjectType: "support_route_resume",

    boundaryCheck: async ({ tenantId }, client) => {
      const status = await readOrganizationStatus(client, tenantId);

      if (status === "active") {
        return { proceed: true };
      }

      return status === "suspended"
        ? { proceed: false, paused: true }
        : { proceed: false, reason: "organization_closed" };
    },

    limits: async () =>
      await Promise.resolve({
        chunkSize: EMAILS_PER_PAGE,
        leaseSeconds: LEASE_SECONDS,
      }),

    processChunk: async (work) => {
      const { requests, more } = await resumePage(work);

      for (const request of requests) {
        await dispatchLedgerRequest(
          { client: work.client, dispatcher },
          mapWorkflowDispatchRequestRow(request),
        );
      }

      return { result: { resumed: requests.length }, hasNext: more };
    },
  };
}
