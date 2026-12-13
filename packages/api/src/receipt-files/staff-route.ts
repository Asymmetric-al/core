import { NextResponse } from "next/server";

import { receiptFileMayBeReleased } from "./publication";
import { receiptFileRenderingOn } from "./render-job";
import { loadReceiptDeliveryContext } from "../admin/contribution-operations/operations";
import { resolveContributionCapabilities } from "../admin/contribution-operations/permissions";
import { assertReceiptSnapshotPdfCapability } from "../admin/contribution-operations/receipt-delivery";
import { ApiHttpError, toErrorResponse } from "../shared/http-errors";
import { asString, isRecord } from "../shared/json-coerce";
import { withPlatformOperation } from "../shared/with-operation";
import type {
  OperationRouteContext,
  PlatformOperationContext,
} from "../shared/with-operation";
import { openReceiptFileStream } from "../storage/receipt-file-store";

import type { ReceiptFilePendingReason, ReceiptFileState } from "./staff-state";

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

function assertRead(error: unknown, message: string) {
  if (error) {
    throw new Error(message);
  }
}

function pendingReason(value: unknown): ReceiptFilePendingReason {
  return typeof value === "string" && Object.hasOwn(PENDING_MESSAGES, value)
    ? (value as ReceiptFilePendingReason)
    : "awaiting_render";
}

export function receiptFileWaitingReason(
  fileRow: Record<string, unknown> | null,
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

function positiveNumber(value: unknown): number | null {
  const number = typeof value === "string" ? Number(value) : value;

  return typeof number === "number" && Number.isFinite(number) && number > 0
    ? number
    : null;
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
  const postedGiftId = isRecord(gift.data) ? asString(gift.data.id) : null;

  if (!postedGiftId) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

  const facts = await supabaseAdmin
    .from("gift_receipt_facts")
    .select("id, facts_version, receipt_number, lines_snapshot")
    .eq("tenant_id", tenantId)
    .eq("posted_gift_id", postedGiftId)
    .order("facts_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  assertRead(facts.error, "Failed to load the receipt facts.");
  const factsRow = isRecord(facts.data) ? facts.data : null;
  const factsId = factsRow ? asString(factsRow.id) : null;
  const factsVersion = factsRow ? positiveNumber(factsRow.facts_version) : null;

  const receiptNumber = factsRow
    ? positiveNumber(factsRow.receipt_number)
    : null;

  if (!factsId || factsVersion === null || receiptNumber === null) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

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
  const fileRow = isRecord(file.data) ? file.data : null;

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
  const byteSize = fileRow ? positiveNumber(fileRow.byte_size) : null;

  if (fileRow?.status === "ready" && storageKey && sha256 && byteSize) {
    if (
      !(await receiptFileMayBeReleased(
        supabaseAdmin,
        tenantId,
        storageKey,
        factsRow?.lines_snapshot,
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
