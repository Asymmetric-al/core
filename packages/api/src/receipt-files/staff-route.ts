import { NextResponse } from "next/server";
import { z } from "zod";

import { receiptFileMayBeReleased, receiptJsonSchema } from "./publication";
import { receiptFileRenderingOn } from "./render-job";
import { loadReceiptDeliveryContext } from "../admin/contribution-operations/operations";
import { resolveContributionCapabilities } from "../admin/contribution-operations/permissions";
import { assertReceiptSnapshotPdfCapability } from "../admin/contribution-operations/receipt-delivery";
import { ApiHttpError, toErrorResponse } from "../shared/http-errors";
import { asString } from "../shared/json-coerce";
import { withPlatformOperation } from "../shared/with-operation";
import type {
  OperationRouteContext,
  PlatformOperationContext,
} from "../shared/with-operation";
import { openReceiptFileStream } from "../storage/receipt-file-store";

import type { ReceiptFilePendingReason, ReceiptFileState } from "./staff-state";
import type { Json } from "@asym/database/types";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOT_FOUND = "Receipt file not found.";

const PENDING_MESSAGES: Readonly<Record<ReceiptFilePendingReason, string>> = {
  awaiting_safe_reissue: "The receipt is waiting for a safe replacement PDF.",
  awaiting_render:
    "The receipt file is in the queue: files are made every 30 minutes, ten at a time.",
  renderer_not_configured:
    "The receipt file is not made: PDF rendering is not turned on.",
  render_failed: "The receipt file is not made: rendering failed three times.",
  template_unknown:
    "The receipt file is not made: its template version is not known.",
};

interface CurrentReceiptFile {
  state: ReceiptFileState;
  storageKey: string | null;
  sha256: string | null;
}

type StaffReceiptFileContext = Pick<
  PlatformOperationContext,
  "supabaseAdmin" | "auth" | "routeContext"
>;

async function contributionIdOf(
  routeContext: OperationRouteContext | undefined,
): Promise<string> {
  const params = await routeContext?.params;
  const value = params?.contributionId;
  const id = Array.isArray(value) ? value[0] : value;

  if (!id || !UUID_PATTERN.test(id)) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

  return id;
}

const pendingReasonSchema = z.enum([
  "awaiting_safe_reissue",
  "awaiting_render",
  "renderer_not_configured",
  "render_failed",
  "template_unknown",
]);

const positiveNumberSchema = z
  .union([z.number(), z.string().transform(Number)])
  .refine((value) => Number.isFinite(value) && value > 0);

const postedGiftRowSchema = z.object({
  id: z.string().refine((value) => value.trim().length > 0),
});

const staffReceiptFactsSchema = z.object({
  id: z.string().refine((value) => value.trim().length > 0),
  facts_version: positiveNumberSchema,
  receipt_number: positiveNumberSchema,
  lines_snapshot: receiptJsonSchema.optional(),
});

const staffReceiptFileRowSchema = z.object({
  status: z.string().nullish(),
  pending_reason: receiptJsonSchema.optional(),
  storage_key: z.string().nullish(),
  sha256: z.string().nullish(),
  byte_size: positiveNumberSchema.nullish().catch(null),
  receipt_file_reissue_pending: z.boolean().nullish(),
});

function assertRead(error: { message?: string } | null, message: string) {
  if (error) {
    throw new Error(message);
  }
}

function pendingReason(value: Json | undefined): ReceiptFilePendingReason {
  const parsed = pendingReasonSchema.safeParse(value);

  return parsed.success ? parsed.data : "awaiting_render";
}

export function receiptFileWaitingReason(
  fileRow: { status?: Json; pending_reason?: Json } | null,
  renderingOn: boolean,
): ReceiptFilePendingReason {
  const reason =
    fileRow?.status === "pending"
      ? pendingReason(fileRow.pending_reason)
      : "awaiting_render";

  if (reason === "awaiting_render" && !renderingOn) {
    return "renderer_not_configured";
  }

  if (reason === "renderer_not_configured" && renderingOn) {
    return "awaiting_render";
  }

  return reason;
}

async function loadCurrentReceiptFile({
  supabaseAdmin,
  auth,
  routeContext,
}: StaffReceiptFileContext): Promise<CurrentReceiptFile> {
  const contributionId = await contributionIdOf(routeContext);
  const tenantId = auth.tenantId;

  const gift = await supabaseAdmin
    .from("posted_gifts")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("donation_id", contributionId)
    .maybeSingle();

  assertRead(gift.error, "Failed to load the posted gift.");
  const parsedGift = postedGiftRowSchema.safeParse(gift.data);

  if (!parsedGift.success) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

  const postedGiftId = parsedGift.data.id;

  const facts = await supabaseAdmin
    .from("gift_receipt_facts")
    .select("id, facts_version, receipt_number, lines_snapshot")
    .eq("tenant_id", tenantId)
    .eq("posted_gift_id", postedGiftId)
    .order("facts_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  assertRead(facts.error, "Failed to load the receipt facts.");
  const parsedFacts = staffReceiptFactsSchema.safeParse(facts.data);

  if (!parsedFacts.success) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

  const factsRow = parsedFacts.data;
  const factsId = factsRow.id;
  const factsVersion = factsRow.facts_version;
  const receiptNumber = factsRow.receipt_number;

  const receiptContext = await loadReceiptDeliveryContext({
    supabaseAdmin,
    tenantId,
    donorId: null,
  });

  assertReceiptSnapshotPdfCapability({
    policy: receiptContext.policy,
    viewerCapabilities: resolveContributionCapabilities(auth),
  });

  const file = await supabaseAdmin
    .from("gift_receipt_files")
    .select(
      "status, pending_reason, storage_key, sha256, byte_size, receipt_file_reissue_pending",
    )
    .eq("tenant_id", tenantId)
    .eq("facts_id", factsId)
    .order("template_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  assertRead(file.error, "Failed to load the receipt file.");
  const parsedFile = staffReceiptFileRowSchema.safeParse(file.data);
  const fileRow = parsedFile.success ? parsedFile.data : null;

  if (fileRow?.receipt_file_reissue_pending === true) {
    return {
      state: {
        state: "pending",
        reason: "awaiting_safe_reissue",
        receiptNumber,
        factsVersion,
      },
      storageKey: null,
      sha256: null,
    };
  }

  const storageKey = fileRow ? asString(fileRow.storage_key) : null;
  const sha256 = fileRow ? asString(fileRow.sha256) : null;
  const byteSize = fileRow?.byte_size ?? null;

  if (
    fileRow?.status === "ready" &&
    storageKey &&
    sha256 &&
    byteSize !== null
  ) {
    if (
      !(await receiptFileMayBeReleased(
        supabaseAdmin,
        tenantId,
        storageKey,
        factsRow.lines_snapshot,
      ))
    ) {
      return {
        state: {
          state: "pending",
          reason: "awaiting_safe_reissue",
          receiptNumber,
          factsVersion,
        },
        storageKey: null,
        sha256: null,
      };
    }

    return {
      state: { state: "ready", receiptNumber, factsVersion, byteSize },
      storageKey,
      sha256,
    };
  }

  return {
    state: {
      state: "pending",
      reason: receiptFileWaitingReason(fileRow, receiptFileRenderingOn()),
      receiptNumber,
      factsVersion,
    },
    storageKey: null,
    sha256: null,
  };
}

function receiptFilename(state: ReceiptFileState) {
  const suffix = state.factsVersion > 1 ? `-v${state.factsVersion}` : "";

  return `receipt-${state.receiptNumber}${suffix}.pdf`;
}

export const GET_RECEIPT_FILE_STATE = withPlatformOperation(
  async ({ supabaseAdmin, auth, requestId, routeContext }) => {
    try {
      const current = await loadCurrentReceiptFile({
        supabaseAdmin,
        auth,
        routeContext,
      });

      return NextResponse.json(current.state, {
        headers: { "cache-control": "private, no-store" },
      });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load the receipt file.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);

export const GET_RECEIPT_FILE_PDF = withPlatformOperation(
  async ({ supabaseAdmin, auth, requestId, routeContext }) => {
    try {
      const current = await loadCurrentReceiptFile({
        supabaseAdmin,
        auth,
        routeContext,
      });

      if (
        current.state.state !== "ready" ||
        !current.storageKey ||
        !current.sha256
      ) {
        const reason =
          current.state.state === "pending"
            ? current.state.reason
            : "awaiting_render";

        throw new ApiHttpError(
          409,
          PENDING_MESSAGES[reason],
          undefined,
          reason,
        );
      }

      const stream = await openReceiptFileStream(
        supabaseAdmin,
        current.storageKey,
      );

      if (!stream) {
        throw new Error("The stored receipt file is missing.");
      }

      return new NextResponse(stream, {
        headers: {
          "cache-control": "private, no-store",
          "content-disposition": `attachment; filename="${receiptFilename(current.state)}"`,
          "content-length": String(current.state.byteSize),
          "content-type": "application/pdf",
          etag: `"${current.sha256}"`,
        },
      });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to download the receipt file.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);
