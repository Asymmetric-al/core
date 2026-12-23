import type { Json } from "@asym/database/types";
import { requestScopeOf } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { receiptFileRenderingOn } from "./render-job";
import { receiptFileUnavailableMessage } from "./staff-state";
import type {
  ReceiptFilePendingReason,
  ReceiptFileState,
  ReceiptFileUnavailableReason,
} from "./staff-state";
import { ApiHttpError, toErrorResponse } from "../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../shared/request-session-client";
import type { RequestSessionClient } from "../shared/request-session-client";
import { withOperation, withPlatformOperation } from "../shared/with-operation";
import type { OperationRouteContext } from "../shared/with-operation";
import {
  RECEIPT_FILE_BUCKET,
  isNotStored,
  openReceiptFileStream,
} from "../storage/receipt-file-store";
import type { ReceiptFileStoreClient } from "../storage/receipt-file-store";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOT_FOUND = "Receipt file not found.";

const PENDING_MESSAGES: Readonly<Record<ReceiptFilePendingReason, string>> = {
  awaiting_answer: "The receipt waits until staff say what the donor received.",
  awaiting_safe_reissue: "The receipt is waiting for a safe replacement PDF.",
  awaiting_render:
    "The receipt file is in the queue: files are made every 30 minutes, ten at a time.",
  renderer_not_configured:
    "The receipt file is not made: PDF rendering is not turned on.",
  render_failed: "The receipt file is not made: rendering failed three times.",
  template_unknown:
    "The receipt file is not made: its template version is not known.",
};

const pendingReasonSchema = z.enum([
  "awaiting_answer",
  "awaiting_safe_reissue",
  "awaiting_render",
  "renderer_not_configured",
  "render_failed",
  "template_unknown",
]);

const printedProjectionSchema = z.string().optional();

const positiveInt = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .transform(Number)
  .pipe(z.number().int().positive());

const staffProjectionRowSchema = z.object({
  file_state: z.enum(["ready", "pending", "reissuing", "unavailable"]),
  pending_reason: z.string().nullable().optional(),
  facts_id: z.guid().nullable(),
  facts_version: positiveInt.nullable(),
  receipt_number: positiveInt.nullable(),
  file_status: z.enum(["ready", "pending", "rendering"]).nullable(),
  storage_key: z.string().min(1).nullable(),
  sha256: z.string().min(1).nullable(),
  byte_size: positiveInt.nullable(),
  requires_projection_check: z.boolean(),
  expected_projection_digests: z.array(z.string()),
});

type StaffProjectionRow = z.infer<typeof staffProjectionRowSchema>;

interface CurrentReceiptFile {
  state: ReceiptFileState;
  factsId: string | null;
  storageKey: string | null;
  sha256: string | null;
  requiresProjectionCheck: boolean;
  expectedProjectionDigests: string[];
}

export function staffReceiptFileProjectionArgs(contributionId: string) {
  return { p_contribution_id: contributionId };
}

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

function pendingReason(value: Json | undefined): ReceiptFilePendingReason {
  const parsed = pendingReasonSchema.safeParse(value);

  return parsed.success ? parsed.data : "awaiting_render";
}

function isUnavailableReason(
  value: unknown,
): value is ReceiptFileUnavailableReason {
  return (
    value === "missing_facts" ||
    value === "inconsistent" ||
    value === "storage_unavailable"
  );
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

function projectionPermitted(
  printed: string | undefined,
  requiresProjectionCheck: boolean,
  expectedDigests: readonly string[],
): boolean {
  if (printed === undefined) {
    return !requiresProjectionCheck;
  }

  return expectedDigests.includes(printed);
}

function mapStaffProjectionRow(row: StaffProjectionRow): CurrentReceiptFile {
  if (
    row.file_state === "unavailable" &&
    isUnavailableReason(row.pending_reason)
  ) {
    const state: ReceiptFileState = {
      state: "unavailable",
      reason: row.pending_reason,
    };

    if (row.receipt_number !== null) {
      state.receiptNumber = row.receipt_number;
    }

    if (row.facts_version !== null) {
      state.factsVersion = row.facts_version;
    }

    return {
      state,
      factsId: row.facts_id,
      storageKey: null,
      sha256: null,
      requiresProjectionCheck: true,
      expectedProjectionDigests: [],
    };
  }

  if (row.receipt_number === null || row.facts_version === null) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

  if (row.file_state === "reissuing") {
    return {
      state: {
        state: "pending",
        reason: "awaiting_safe_reissue",
        receiptNumber: row.receipt_number,
        factsVersion: row.facts_version,
      },
      factsId: row.facts_id,
      storageKey: null,
      sha256: null,
      requiresProjectionCheck: true,
      expectedProjectionDigests: [],
    };
  }

  if (
    row.file_state === "ready" &&
    row.storage_key &&
    row.sha256 &&
    row.byte_size !== null
  ) {
    return {
      state: {
        state: "ready",
        receiptNumber: row.receipt_number,
        factsVersion: row.facts_version,
        byteSize: row.byte_size,
      },
      factsId: row.facts_id,
      storageKey: row.storage_key,
      sha256: row.sha256,
      requiresProjectionCheck: row.requires_projection_check,
      expectedProjectionDigests: row.expected_projection_digests,
    };
  }

  const effectiveRow = {
    status: row.file_status ?? "pending",
    pending_reason: row.pending_reason ?? "awaiting_render",
  };

  return {
    state: {
      state: "pending",
      reason: receiptFileWaitingReason(effectiveRow, receiptFileRenderingOn()),
      receiptNumber: row.receipt_number,
      factsVersion: row.facts_version,
    },
    factsId: row.facts_id,
    storageKey: null,
    sha256: null,
    requiresProjectionCheck: true,
    expectedProjectionDigests: [],
  };
}

async function loadCurrentReceiptFile(
  sessionClient: Pick<RequestSessionClient, "rpc">,
  contributionId: string,
): Promise<CurrentReceiptFile> {
  const result = await sessionClient.rpc(
    "staff_receipt_file_projection",
    staffReceiptFileProjectionArgs(contributionId),
  );

  if (result.error) {
    if (result.error.code === "42501") {
      throw new ApiHttpError(
        403,
        result.error.message || "Forbidden: requires receipt capability",
      );
    }

    throw new Error("Failed to load the receipt file.");
  }

  const rows = z.array(staffProjectionRowSchema).parse(result.data ?? []);
  const row = rows[0];

  if (!row) {
    throw new ApiHttpError(404, NOT_FOUND);
  }

  return mapStaffProjectionRow(row);
}

function throwNotDownloadable(current: CurrentReceiptFile): never {
  if (current.state.state === "unavailable") {
    throw new ApiHttpError(
      409,
      receiptFileUnavailableMessage(current.state.reason),
      undefined,
      current.state.reason,
    );
  }

  const reason =
    current.state.state === "pending"
      ? current.state.reason
      : "awaiting_render";

  throw new ApiHttpError(409, PENDING_MESSAGES[reason], undefined, reason);
}

async function inspectStorageProjection(
  storageClient: ReceiptFileStoreClient,
  current: CurrentReceiptFile,
): Promise<string | undefined> {
  if (!current.storageKey) {
    throwNotDownloadable(current);
  }

  const { data, error } = await storageClient.storage
    .from(RECEIPT_FILE_BUCKET)
    .info(current.storageKey);

  const missing = !data;

  if (error) {
    if (isNotStored(error)) {
      throw new Error("The stored receipt file is missing.");
    }

    throw new Error("Could not verify the stored receipt file.");
  }

  if (missing) {
    throw new Error("The stored receipt file is missing.");
  }

  const printed = printedProjectionSchema.safeParse(
    data.metadata?.receiptProjection,
  );

  if (
    !printed.success ||
    !projectionPermitted(
      printed.data,
      current.requiresProjectionCheck,
      current.expectedProjectionDigests,
    )
  ) {
    throw new ApiHttpError(
      409,
      PENDING_MESSAGES.awaiting_safe_reissue,
      undefined,
      "awaiting_safe_reissue",
    );
  }

  return printed.data;
}

function receiptFilename(state: Extract<ReceiptFileState, { state: "ready" }>) {
  const suffix = state.factsVersion > 1 ? `-v${state.factsVersion}` : "";

  return `receipt-${state.receiptNumber}${suffix}.pdf`;
}

function assertReprovedCurrent(
  reproved: CurrentReceiptFile,
  initial: CurrentReceiptFile,
  printed: string | undefined,
) {
  if (
    reproved.state.state !== "ready" ||
    initial.state.state !== "ready" ||
    !reproved.storageKey ||
    !reproved.sha256
  ) {
    throwNotDownloadable(reproved);
  }

  if (
    reproved.factsId !== initial.factsId ||
    reproved.state.factsVersion !== initial.state.factsVersion ||
    reproved.storageKey !== initial.storageKey ||
    reproved.sha256 !== initial.sha256 ||
    reproved.state.byteSize !== initial.state.byteSize
  ) {
    throw new ApiHttpError(
      409,
      PENDING_MESSAGES.awaiting_render,
      undefined,
      "awaiting_render",
    );
  }

  if (
    !projectionPermitted(
      printed,
      reproved.requiresProjectionCheck,
      reproved.expectedProjectionDigests,
    )
  ) {
    throw new ApiHttpError(
      409,
      PENDING_MESSAGES.awaiting_safe_reissue,
      undefined,
      "awaiting_safe_reissue",
    );
  }
}

export const GET_RECEIPT_FILE_STATE = withOperation(
  async ({ sessionClient, requestId, routeContext }) => {
    try {
      const contributionId = await contributionIdOf(routeContext);

      const current = await loadCurrentReceiptFile(
        sessionClient,
        contributionId,
      );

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
  async ({ supabaseAdmin, audit, auth, request, requestId, routeContext }) => {
    try {
      const contributionId = await contributionIdOf(routeContext);
      const scope = requestScopeOf(auth);

      if (!scope) {
        throw new ApiHttpError(403, "Active assignment required");
      }

      if (!requestCarriesSupabaseSession(request)) {
        throw new ApiHttpError(
          401,
          "A Supabase session is required.",
          undefined,
          "SESSION_REQUIRED",
        );
      }

      const sessionClient = await createRequestSessionClient(request, scope);

      const current = await loadCurrentReceiptFile(
        sessionClient,
        contributionId,
      );

      if (
        current.state.state !== "ready" ||
        !current.factsId ||
        !current.storageKey ||
        !current.sha256
      ) {
        throwNotDownloadable(current);
      }

      const printed = await inspectStorageProjection(supabaseAdmin, current);

      const stream = await openReceiptFileStream(
        supabaseAdmin,
        current.storageKey,
      );

      if (!stream) {
        throw new Error("The stored receipt file is missing.");
      }

      try {
        const reproved = await loadCurrentReceiptFile(
          sessionClient,
          contributionId,
        );

        assertReprovedCurrent(reproved, current, printed);
        await audit.logExport(
          "receipt_file_downloaded",
          "receipt_file",
          current.factsId,
          {
            contributionId,
            receiptNumber: current.state.receiptNumber,
            factsVersion: current.state.factsVersion,
          },
        );
      } catch (error) {
        await stream.cancel().catch(() => undefined);
        throw error;
      }

      return new NextResponse(stream, {
        headers: {
          "cache-control": "private, no-store",
          "content-disposition": `attachment; filename="${receiptFilename(current.state)}"`,
          "content-length": String(current.state.byteSize),
          "content-type": "application/pdf",
          etag: `"${current.sha256}"`,
          "x-content-type-options": "nosniff",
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
