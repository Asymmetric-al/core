import { after, NextResponse } from "next/server";
import { scan, scanEnabled } from "./index";
import type { Search } from "./index";
import { ApiHttpError } from "../../shared/api-http-error";
import { withOperation } from "../../shared/with-operation";
import { dispatchWorkflowEvent } from "../../workflows/dispatch";
import { DUPLICATE_SCAN_EVENT } from "../../workflows/events";

const headers = { "Cache-Control": "private, no-store" };

const unavailable = () =>
  NextResponse.json(
    { error: "duplicate_scan_unavailable" },
    { status: 503, headers },
  );

export async function searchNow(
  tenantId: string,
  next: Search,
  wake: () => void,
  enabled = scanEnabled(),
) {
  if (!enabled) {
    return unavailable();
  }

  try {
    const result = await scan({ tenantId, next });

    if ("more" in result && result.more) {
      wake();
    }

    return NextResponse.json(result, { headers });
  } catch (error) {
    if (error instanceof ApiHttpError) {
      throw error;
    }

    return unavailable();
  }
}

export function createDuplicateSearch(
  ports?: Parameters<typeof withOperation>[2],
) {
  return withOperation(
    async ({ auth, requestId, sessionClient }) =>
      await searchNow(
        auth.tenantId,
        async (id, limit) =>
          await sessionClient.rpc("scan_crm_duplicates_now", {
            p_tenant_id: id,
            p_limit: limit,
          }),
        () =>
          after(async () => {
            await dispatchWorkflowEvent({
              name: DUPLICATE_SCAN_EVENT,
              envelope: {
                tenantId: auth.tenantId,
                workflowName: DUPLICATE_SCAN_EVENT,
                schemaVersion: 1,
                subject: { type: "duplicate_scan", id: requestId },
              },
              dedupeId: `${DUPLICATE_SCAN_EVENT}:${requestId}`,
            });
          }),
      ),
    { capability: "admin.crm.manage", roleClasses: ["staff"] },
    ports,
  );
}

export const POST = createDuplicateSearch();
