import { pictureReason } from "../media/picture-use";
import type { PictureUse } from "../media/picture-use";
import { getAdminClient } from "@asym/database/supabase/admin";
import { rpcArgs, toJson } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { z } from "zod";

import { provesRollback } from "../../shared/command-outcome";
import { ApiHttpError, logApiError } from "../../shared/http-errors";

const EXPECTED_PUBLICATION_ERRORS = new Set([
  "40001",
  "55006",
  "40P01",
  "57014",
  "55P03",
]);

export function publicationBusyStatus(code: string | undefined) {
  if (code === "40001" || code === "55006") {
    return 409;
  }

  return provesRollback(code) ? 503 : null;
}

export type PublishBodyValue =
  | boolean
  | number
  | string
  | null
  | undefined
  | readonly PublishBodyValue[]
  | { readonly [key: string]: PublishBodyValue };

export type PublishBodyObject = {
  readonly [key: string]: PublishBodyValue;
};

export type FulfilSitePublishInput = {
  intentId: string;
  pageDocId: string | null;
  pageVersionId: string | null;
  pageVersionUpdatedAt?: string | null;
  pageSlug: string | null;
  pageBody: PublishBodyObject | null;
  pageMediaAssetIds: string[];
  pageReferencedWorkerIds: string[];
  pageReferencedFundIds: string[];
  pageReferencedPagePaths?: string[];
  navigationDocId: string | null;
  navigationUpdatedAt: string | null;
  navigationBody: PublishBodyObject | null;
  navigationReferencedWorkerIds?: string[];
  navigationReferencedFundIds?: string[];
  navigationReferencedPagePaths?: string[];
  contentDigest: string;
};

export const PUBLISH_CODES = {
  published: "published",
  replay: "replay",
  stale: "stale",
  superseded: "live_release_changed",
  expired: "intent_expired",
  revoked: "revoked",
  missingOrOutsideScope: "not_found",
  busy: "busy",
  unknown: "outcome_unknown",
} as const;

export const PUBLISH_UNKNOWN =
  "We couldn't confirm the result. Please try again.";

export const PUBLISH_ACCESS_CHANGED = "This website or your access changed.";

export const PUBLISH_REVOKED =
  "You no longer have permission to publish on this website.";

export type FulfilSitePublishResult = {
  code: typeof PUBLISH_CODES.published | typeof PUBLISH_CODES.replay;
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

const nonEmptyNullableStringSchema = z.string().min(1).nullable().catch(null);

const finiteNullableNumberSchema = z
  .union([
    z.number(),
    z
      .string()
      .min(1)
      .transform(Number)
      .refine((value) => Number.isFinite(value)),
  ])
  .nullable()
  .catch(null);

const fulfilPayloadSchema = z.object({
  tenant_id: z.guid(),
  intent_id: z.guid(),
  site_id: z.guid(),
  reach: z.enum(["listed", "link_only"]),
  page_release_id: z.guid().nullable(),
  navigation_release_id: z.guid().nullable(),
  page_head_revision: finiteNullableNumberSchema,
  navigation_head_revision: finiteNullableNumberSchema,
  path: nonEmptyNullableStringSchema,
  already_fulfilled: z.boolean(),
});

function parseFulfilPayload(
  data: Json,
  input: FulfilSitePublishInput,
): FulfilSitePublishResult {
  const parsed = fulfilPayloadSchema.safeParse(data);

  if (
    !parsed.success ||
    parsed.data.intent_id.toLowerCase() !== input.intentId.toLowerCase() ||
    (parsed.data.page_release_id === null) !== (input.pageDocId === null) ||
    (parsed.data.navigation_release_id === null) !==
      (input.navigationDocId === null)
  ) {
    throw new ApiHttpError(
      500,
      PUBLISH_UNKNOWN,
      undefined,
      PUBLISH_CODES.unknown,
    );
  }

  return {
    code: parsed.data.already_fulfilled
      ? PUBLISH_CODES.replay
      : PUBLISH_CODES.published,
    tenantId: parsed.data.tenant_id.toLowerCase(),
    intentId: parsed.data.intent_id.toLowerCase(),
    siteId: parsed.data.site_id.toLowerCase(),
    pageReleaseId: parsed.data.page_release_id?.toLowerCase() ?? null,
    navigationReleaseId:
      parsed.data.navigation_release_id?.toLowerCase() ?? null,
    pageHeadRevision: parsed.data.page_head_revision,
    navigationHeadRevision: parsed.data.navigation_head_revision,
    reach: parsed.data.reach,
    path: parsed.data.path,
    alreadyFulfilled: parsed.data.already_fulfilled,
  };
}

export class PictureRefusalError extends ApiHttpError {
  override readonly name = "PictureRefusalError";
  readonly assetId: string;
  readonly reason: PictureUse["reason"];
  readonly pageId?: string;

  constructor(assetId: string, reason: PictureUse["reason"], pageId?: string) {
    super(
      400,
      "Check this picture before publishing.",
      undefined,
      "picture_not_allowed",
    );

    this.assetId = assetId;
    this.reason = reason;
    this.pageId = pageId;
  }
}

export async function fulfilSitePublish(
  input: FulfilSitePublishInput,
): Promise<FulfilSitePublishResult> {
  const { client, error } = getAdminClient();

  if (error || !client) {
    throw new ApiHttpError(
      503,
      "Publish fulfillment is temporarily unavailable.",
      undefined,
      PUBLISH_CODES.busy,
    );
  }

  const { data, error: rpcError } = await client.rpc(
    "fulfil_site_publish",
    rpcArgs("fulfil_site_publish", {
      p_intent_id: input.intentId.toLowerCase(),
      p_page_doc_id: input.pageDocId?.toLowerCase() ?? null,
      p_page_version_id: input.pageVersionId?.toLowerCase() ?? null,
      p_page_version_updated_at: input.pageVersionUpdatedAt ?? null,
      p_page_slug: input.pageSlug,
      p_page_body: input.pageBody === null ? null : toJson(input.pageBody),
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
      p_navigation_body:
        input.navigationBody === null ? null : toJson(input.navigationBody),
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
    }),
  );

  if (rpcError) {
    if (!EXPECTED_PUBLICATION_ERRORS.has(rpcError.code)) {
      logApiError("cms.publish.fulfil", rpcError);
    }

    if (rpcError.code === "42501" && rpcError.hint === "picture_not_allowed") {
      const reason = pictureReason.safeParse(rpcError.message);

      const target = z
        .tuple([z.guid(), z.guid().optional()])
        .safeParse(rpcError.details?.split(":"));

      if (reason.success && target.success && reason.data !== "confirmed") {
        const [assetId, pageId] = target.data;
        throw new PictureRefusalError(assetId, reason.data, pageId);
      }
    }

    if (rpcError.code === "55P03") {
      throw new ApiHttpError(
        503,
        "Somebody else is publishing on this website or changing a worker's record. Nothing was published. Try again.",
        undefined,
        PUBLISH_CODES.busy,
      );
    }

    if (
      rpcError.hint === "branch_changed" ||
      rpcError.hint === "branch_blocked" ||
      rpcError.hint === "page_parent_required"
    ) {
      throw new ApiHttpError(
        rpcError.hint === "branch_changed" ? 409 : 400,
        rpcError.message,
        undefined,
        rpcError.hint,
      );
    }

    if (rpcError.code === "23505" && rpcError.hint === "address_reserved") {
      throw new ApiHttpError(409, rpcError.message, undefined, rpcError.hint);
    }

    if (
      (rpcError.code === "40001" && rpcError.hint === "head_cas_conflict") ||
      (rpcError.code === "22023" && rpcError.hint === "invalid_page_path")
    ) {
      throw new ApiHttpError(
        409,
        "The published version changed. Review it before continuing.",
        undefined,
        PUBLISH_CODES.superseded,
      );
    }

    if (
      rpcError.code === "22023" &&
      (rpcError.hint === "intent_expired" ||
        rpcError.hint === "intent_already_fulfilled")
    ) {
      throw new ApiHttpError(
        400,
        rpcError.hint === "intent_expired"
          ? "This confirmation expired. Review your latest save and confirm again."
          : "This confirmation has already been used. Review your choices and confirm again.",
        undefined,
        rpcError.hint,
      );
    }

    if (rpcError.code === "22023" && rpcError.hint === "intent_pair_mismatch") {
      throw new ApiHttpError(
        400,
        "The saved version changed. Review your latest save and confirm again.",
        undefined,
        PUBLISH_CODES.stale,
      );
    }

    if (rpcError.code === "42501") {
      if (rpcError.hint || rpcError.details) {
        throw new ApiHttpError(403, "Forbidden");
      }

      throw new ApiHttpError(
        403,
        PUBLISH_ACCESS_CHANGED,
        undefined,
        PUBLISH_CODES.revoked,
      );
    }

    if (
      rpcError.code === "22023" &&
      (rpcError.hint === "navigation_page_link_only" ||
        rpcError.hint === "navigation_purpose_taken" ||
        rpcError.hint === "navigation_page_moved")
    ) {
      throw new ApiHttpError(400, rpcError.message);
    }

    if (
      rpcError.code === "22023" ||
      rpcError.code === "22004" ||
      rpcError.code === "23514"
    ) {
      throw new ApiHttpError(400, "Invalid publish payload");
    }

    if (rpcError.code === "P0002") {
      throw new ApiHttpError(
        404,
        "Publish intent not found",
        undefined,
        PUBLISH_CODES.missingOrOutsideScope,
      );
    }

    if (rpcError.code === "23505") {
      throw new ApiHttpError(409, "Publish conflict");
    }

    const busy = publicationBusyStatus(rpcError.code);

    if (busy) {
      throw new ApiHttpError(
        busy,
        "Nothing was published. Try again.",
        undefined,
        PUBLISH_CODES.busy,
      );
    }

    throw new ApiHttpError(
      503,
      PUBLISH_UNKNOWN,
      undefined,
      PUBLISH_CODES.unknown,
    );
  }

  return parseFulfilPayload(data, input);
}
