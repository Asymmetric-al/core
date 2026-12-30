import { z } from "zod";

import { ApiHttpError } from "../../shared/http-errors";
import { uploadReceipt } from "./receipt";

import type { RequestSessionClient } from "../../shared/request-session-client";

export async function readCmsUploads(
  client: RequestSessionClient,
  tenantId: string,
  filter: { operationId?: string | null; assetId?: string },
) {
  const { data, error } = await client.rpc("cms_media_uploads", {
    p_tenant_id: tenantId,
    p_operation_id: filter.operationId ?? null,
    p_asset_id: filter.assetId ?? null,
  });

  if (error) {
    throw new ApiHttpError(
      error.code === "42501" ? 403 : 503,
      "We can’t check your uploads right now.",
    );
  }

  const receipts = z.array(uploadReceipt).max(100).safeParse(data);

  if (!receipts.success) {
    throw new ApiHttpError(503, "We can’t check your uploads right now.");
  }

  return receipts.data;
}
