import {
  getAuthContext,
  hasContextRoleClass,
  requestScopeOf,
  requireAuth,
} from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, toErrorResponse } from "../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../shared/request-session-client";
import type { RequestSessionClient } from "../shared/request-session-client";
import {
  RECEIPT_FILE_BUCKET,
  isNotStored,
  openReceiptFileStream,
} from "../storage/receipt-file-store";
import type { ReceiptFileStoreClient } from "../storage/receipt-file-store";

import type { NextRequest } from "next/server";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const postedGiftIdSchema = z.string().regex(UUID_PATTERN);
const NOT_FOUND = "Receipt file not found.";
const NOT_READY = "The receipt file is not ready yet.";
const NOT_READY_CODE = "receipt_file_not_ready";
const REISSUING = "This receipt is being reissued.";
const REISSUING_CODE = "receipt_awaiting_safe_reissue";

const UNAVAILABLE =
  "The receipt file is unavailable. Contact the organization.";

const UNAVAILABLE_CODE = "receipt_file_unavailable";

const printedProjectionSchema = z.string().optional();

const positiveInt = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .transform(Number)
  .pipe(z.number().int().positive());

const donorDownloadRowSchema = z.object({
  file_state: z.enum(["ready", "pending", "reissuing", "unavailable"]),
  pending_reason: z.string().nullable().optional(),
  facts_id: z.guid().nullable(),
  facts_version: positiveInt.nullable(),
  receipt_number: positiveInt.nullable(),
  storage_key: z.string().min(1).nullable(),
  sha256: z.string().min(1).nullable(),
  byte_size: positiveInt.nullable(),
  requires_projection_check: z.boolean(),
  expected_projection_digests: z.array(z.string()),
});

type DonorDownloadRow = z.infer<typeof donorDownloadRowSchema>;

type ReadyDonorDownload = {
  factsId: string;
  factsVersion: number;
  receiptNumber: number;
  storageKey: string;
  sha256: string;
  byteSize: number;
  requiresProjectionCheck: boolean;
  expectedProjectionDigests: string[];
};

type DonorReceiptFileRouteContext = {
  params: Promise<{ postedGiftId: string }>;
};

export function donorReceiptFileDownloadArgs(postedGiftId: string) {
  return { p_posted_gift_id: postedGiftId };
}

function notFound() {
  return new ApiHttpError(404, NOT_FOUND);
}

async function postedGiftIdOf(
  context: DonorReceiptFileRouteContext,
): Promise<string> {
  const { postedGiftId } = await context.params;

  const parsed = postedGiftIdSchema.safeParse(postedGiftId);

  if (!parsed.success) {
    throw notFound();
  }

  return parsed.data;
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

async function loadDonorDownloadRow(
  sessionClient: Pick<RequestSessionClient, "rpc">,
  postedGiftId: string,
): Promise<DonorDownloadRow | null> {
  const result = await sessionClient.rpc(
    "donor_own_receipt_file_download",
    donorReceiptFileDownloadArgs(postedGiftId),
  );

  if (result.error) {
    if (result.error.code === "21000" || result.error.code === "42501") {
      throw notFound();
    }

    throw new Error("Failed to load the receipt file.");
  }

  const rows = z.array(donorDownloadRowSchema).parse(result.data ?? []);

  return rows[0] ?? null;
}

function requireReadyDonorDownload(
  row: DonorDownloadRow | null,
): ReadyDonorDownload {
  if (!row) {
    throw notFound();
  }

  if (row.file_state === "reissuing") {
    throw new ApiHttpError(409, REISSUING, undefined, REISSUING_CODE);
  }

  if (row.file_state === "unavailable") {
    throw new ApiHttpError(409, UNAVAILABLE, undefined, UNAVAILABLE_CODE);
  }

  if (
    row.file_state !== "ready" ||
    !row.facts_id ||
    row.facts_version === null ||
    row.receipt_number === null ||
    !row.storage_key ||
    !row.sha256 ||
    row.byte_size === null
  ) {
    throw new ApiHttpError(409, NOT_READY, undefined, NOT_READY_CODE);
  }

  return {
    factsId: row.facts_id,
    factsVersion: row.facts_version,
    receiptNumber: row.receipt_number,
    storageKey: row.storage_key,
    sha256: row.sha256,
    byteSize: row.byte_size,
    requiresProjectionCheck: row.requires_projection_check,
    expectedProjectionDigests: row.expected_projection_digests,
  };
}

async function inspectStorageProjection(
  storageClient: ReceiptFileStoreClient,
  target: ReadyDonorDownload,
): Promise<string | undefined> {
  const { data, error } = await storageClient.storage
    .from(RECEIPT_FILE_BUCKET)
    .info(target.storageKey);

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
      target.requiresProjectionCheck,
      target.expectedProjectionDigests,
    )
  ) {
    throw new ApiHttpError(
      409,
      "The receipt is waiting for a safe replacement PDF.",
      undefined,
      REISSUING_CODE,
    );
  }

  return printed.data;
}

function assertReprovedCurrent(
  reproved: ReadyDonorDownload,
  expected: ReadyDonorDownload,
  printed: string | undefined,
) {
  if (
    reproved.factsId !== expected.factsId ||
    reproved.factsVersion !== expected.factsVersion ||
    reproved.storageKey !== expected.storageKey ||
    reproved.sha256 !== expected.sha256 ||
    reproved.byteSize !== expected.byteSize
  ) {
    throw new ApiHttpError(409, NOT_READY, undefined, NOT_READY_CODE);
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
      "The receipt is waiting for a safe replacement PDF.",
      undefined,
      REISSUING_CODE,
    );
  }
}

export async function GET_DONOR_RECEIPT_FILE(
  request: NextRequest,
  context: DonorReceiptFileRouteContext,
): Promise<NextResponse> {
  try {
    const auth = await getAuthContext(request);
    requireAuth(auth);

    if (!hasContextRoleClass(auth, "donor")) {
      throw notFound();
    }

    const postedGiftId = await postedGiftIdOf(context);
    const scope = requestScopeOf(auth);

    if (!scope) {
      throw notFound();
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

    const initial = requireReadyDonorDownload(
      await loadDonorDownloadRow(sessionClient, postedGiftId),
    );

    const { client: supabaseAdmin, error: adminError } = getAdminClient();

    if (!supabaseAdmin) {
      return NextResponse.json({ error: adminError }, { status: 503 });
    }

    const printed = await inspectStorageProjection(supabaseAdmin, initial);

    const stream = await openReceiptFileStream(
      supabaseAdmin,
      initial.storageKey,
    );

    if (!stream) {
      throw new Error("The stored receipt file is missing.");
    }

    try {
      const reproved = requireReadyDonorDownload(
        await loadDonorDownloadRow(sessionClient, postedGiftId),
      );

      assertReprovedCurrent(reproved, initial, printed);
    } catch (error) {
      await stream.cancel().catch(() => undefined);
      throw error;
    }

    const suffix = initial.factsVersion > 1 ? `-v${initial.factsVersion}` : "";

    return new NextResponse(stream, {
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": `attachment; filename="receipt-${initial.receiptNumber}${suffix}.pdf"`,
        "content-length": String(initial.byteSize),
        "content-type": "application/pdf",
        etag: `"${initial.sha256}"`,
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    return toErrorResponse(error, "Failed to download the receipt file.");
  }
}
