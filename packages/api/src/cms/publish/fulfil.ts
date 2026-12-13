import { getAdminClient } from "@asym/database/supabase/admin";

import { provesRollback } from "../../shared/command-outcome";
import { ApiHttpError } from "../../shared/http-errors";

export type FulfilSitePublishInput = {
  intentId: string;
  pageDocId: string | null;
  pageVersionId: string | null;
  pageSlug: string | null;
  pageBody: Record<string, unknown> | null;
  pageMediaAssetIds: string[];
  pageReferencedWorkerIds: string[];
  pageReferencedFundIds: string[];
  pageReferencedPagePaths?: string[];
  navigationDocId: string | null;
  navigationUpdatedAt: string | null;
  navigationBody: Record<string, unknown> | null;
  navigationReferencedWorkerIds?: string[];
  navigationReferencedFundIds?: string[];
  navigationReferencedPagePaths?: string[];
  contentDigest: string;
};

export type FulfilSitePublishResult = {
  tenantId: string;
  intentId: string;
  siteId: string;
  pageReleaseId: string | null;
  navigationReleaseId: string | null;
  pageHeadRevision: number | null;
  navigationHeadRevision: number | null;
  reach: "listed" | "link_only";
  path: string | null;
  alreadyFulfilled: boolean;
};

type FulfilRpcClient = {
  rpc: (
    name: "fulfil_site_publish",
    params: Record<string, unknown>,
  ) => Promise<{
    data: unknown;
    error: { code?: string; message?: string; details?: string } | null;
  }>;
};

function parseNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseNullableNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;

  if (typeof value === "string" && value.length > 0) {
    const parsed = Number(value);

    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function parseFulfilPayload(data: unknown): FulfilSitePublishResult {
  if (!data || typeof data !== "object") {
    throw new ApiHttpError(500, "Failed to fulfil site publish");
  }

  const record = data as Record<string, unknown>;
  const tenantId = parseNullableString(record.tenant_id);
  const intentId = parseNullableString(record.intent_id);
  const siteId = parseNullableString(record.site_id);
  const reach = record.reach;

  if (
    !tenantId ||
    !intentId ||
    !siteId ||
    (reach !== "listed" && reach !== "link_only")
  ) {
    throw new ApiHttpError(500, "Failed to fulfil site publish");
  }

  return {
    tenantId: tenantId.toLowerCase(),
    intentId: intentId.toLowerCase(),
    siteId: siteId.toLowerCase(),
    pageReleaseId:
      parseNullableString(record.page_release_id)?.toLowerCase() ?? null,
    navigationReleaseId:
      parseNullableString(record.navigation_release_id)?.toLowerCase() ?? null,
    pageHeadRevision: parseNullableNumber(record.page_head_revision),
    navigationHeadRevision: parseNullableNumber(
      record.navigation_head_revision,
    ),
    reach,
    path: parseNullableString(record.path),
    alreadyFulfilled: Boolean(record.already_fulfilled),
  };
}

export async function fulfilSitePublish(
  input: FulfilSitePublishInput,
): Promise<FulfilSitePublishResult> {
  const { client, error } = getAdminClient();

  if (error || !client) {
    throw new ApiHttpError(
      503,
      "Publish fulfillment is temporarily unavailable.",
    );
  }

  const { data, error: rpcError } = await (
    client as unknown as FulfilRpcClient
  ).rpc("fulfil_site_publish", {
    p_intent_id: input.intentId.toLowerCase(),
    p_page_doc_id: input.pageDocId?.toLowerCase() ?? null,
    p_page_version_id: input.pageVersionId?.toLowerCase() ?? null,
    p_page_slug: input.pageSlug,
    p_page_body: input.pageBody,
    p_page_media_asset_ids: input.pageMediaAssetIds.map((id) =>
      id.toLowerCase(),
    ),
    p_page_referenced_worker_ids: input.pageReferencedWorkerIds.map((id) =>
      id.toLowerCase(),
    ),
    p_page_referenced_fund_ids: input.pageReferencedFundIds.map((id) =>
      id.toLowerCase(),
    ),
    p_navigation_doc_id: input.navigationDocId?.toLowerCase() ?? null,
    p_navigation_updated_at: input.navigationUpdatedAt,
    p_navigation_body: input.navigationBody,
    p_content_digest: input.contentDigest,
    p_navigation_referenced_worker_ids: (
      input.navigationReferencedWorkerIds ?? []
    ).map((id) => id.toLowerCase()),
    p_navigation_referenced_fund_ids: (
      input.navigationReferencedFundIds ?? []
    ).map((id) => id.toLowerCase()),
    p_page_referenced_page_paths: input.pageReferencedPagePaths ?? [],
    p_navigation_referenced_page_paths:
      input.navigationReferencedPagePaths ?? [],
  });

  if (rpcError) {
    if (rpcError.code === "42501") {
      throw new ApiHttpError(
        403,
        rpcError.message || "Forbidden",
        undefined,
        rpcError.details,
      );
    }

    if (
      rpcError.code === "22023" ||
      rpcError.code === "22004" ||
      rpcError.code === "23514"
    ) {
      throw new ApiHttpError(
        400,
        rpcError.message || "Invalid publish payload",
      );
    }

    if (rpcError.code === "P0002") {
      throw new ApiHttpError(
        404,
        rpcError.message || "Publish intent not found",
      );
    }

    if (
      rpcError.code === "40001" ||
      rpcError.code === "23505" ||
      rpcError.code === "55006"
    ) {
      throw new ApiHttpError(409, rpcError.message || "Publish conflict");
    }

    if (!provesRollback(rpcError.code)) {
      throw new ApiHttpError(
        503,
        "Publish outcome could not be confirmed; retry safely.",
      );
    }

    throw new ApiHttpError(500, "Failed to fulfil site publish");
  }

  return parseFulfilPayload(data);
}
