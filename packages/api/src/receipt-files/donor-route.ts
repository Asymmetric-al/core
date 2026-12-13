import {
  getAuthContext,
  hasContextRoleClass,
  requireAuth,
} from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import { NextResponse } from "next/server";

import { receiptFileMayBeReleased } from "./publication";
import { resolveDonorPortalContext } from "../donor-portal/service";
import { ApiHttpError, toErrorResponse } from "../shared/http-errors";
import { asString, isRecord } from "../shared/json-coerce";
import { openReceiptFileStream } from "../storage/receipt-file-store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { NextRequest } from "next/server";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOT_FOUND = "Receipt file not found.";
const NOT_READY = "The receipt file is not ready yet.";
const NOT_READY_CODE = "receipt_file_not_ready";

type DonorReceiptFileRouteContext = {
  params: Promise<{ postedGiftId: string }>;
};

function notFound() {
  return new ApiHttpError(404, NOT_FOUND);
}

function assertRead(error: unknown, message: string) {
  if (error) {
    throw new Error(message);
  }
}

function positiveNumber(value: unknown): number | null {
  const number = typeof value === "string" ? Number(value) : value;

  return typeof number === "number" && Number.isFinite(number) && number > 0
    ? number
    : null;
}

async function postedGiftIdOf(
  context: DonorReceiptFileRouteContext,
): Promise<string> {
  const { postedGiftId } = await context.params;

  if (typeof postedGiftId !== "string" || !UUID_PATTERN.test(postedGiftId)) {
    throw notFound();
  }

  return postedGiftId;
}

async function ownDonorRecord(
  supabaseAdmin: AdminSupabaseClient,
  auth: AuthenticatedContext,
) {
  try {
    const { donor } = await resolveDonorPortalContext(
      supabaseAdmin,
      auth.profileId,
      auth.tenantId,
    );

    return donor;
  } catch (error) {
    if (
      error instanceof ApiHttpError &&
      (error.status === 404 || error.status === 409)
    ) {
      throw notFound();
    }

    throw error;
  }
}

async function downloadOwnReceiptFile(
  supabaseAdmin: AdminSupabaseClient,
  auth: AuthenticatedContext,
  context: DonorReceiptFileRouteContext,
): Promise<NextResponse> {
  const postedGiftId = await postedGiftIdOf(context);
  const donor = await ownDonorRecord(supabaseAdmin, auth);
  const tenantId = donor.tenant_id;

  const facts = await supabaseAdmin
    .from("gift_receipt_facts")
    .select("id, facts_version, receipt_number, donor_id, lines_snapshot")
    .eq("tenant_id", tenantId)
    .eq("posted_gift_id", postedGiftId)
    .order("facts_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  assertRead(facts.error, "Failed to load the receipt facts.");
  const current = isRecord(facts.data) ? facts.data : null;
  const factsId = current ? asString(current.id) : null;
  const factsVersion = current ? positiveNumber(current.facts_version) : null;
  const receiptNumber = current ? positiveNumber(current.receipt_number) : null;

  if (!current || !factsId || factsVersion === null || receiptNumber === null) {
    throw notFound();
  }

  if (asString(current.donor_id) !== donor.id) {
    throw notFound();
  }

  const file = await supabaseAdmin
    .from("gift_receipt_files")
    .select(
      "status, storage_key, sha256, byte_size, receipt_file_reissue_pending",
    )
    .eq("tenant_id", tenantId)
    .eq("facts_id", factsId)
    .order("template_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  assertRead(file.error, "Failed to load the receipt file.");
  const row = isRecord(file.data) ? file.data : null;

  if (row?.receipt_file_reissue_pending === true) {
    throw new ApiHttpError(
      409,
      "This receipt is being reissued.",
      undefined,
      "receipt_awaiting_safe_reissue",
    );
  }

  const storageKey = row ? asString(row.storage_key) : null;
  const sha256 = row ? asString(row.sha256) : null;
  const byteSize = row ? positiveNumber(row.byte_size) : null;

  if (row?.status !== "ready" || !storageKey || !sha256 || !byteSize) {
    throw new ApiHttpError(409, NOT_READY, undefined, NOT_READY_CODE);
  }

  if (
    !(await receiptFileMayBeReleased(
      supabaseAdmin,
      tenantId,
      storageKey,
      current?.lines_snapshot,
    ))
  ) {
    throw new ApiHttpError(
      409,
      "The receipt is waiting for a safe replacement PDF.",
      undefined,
      "receipt_awaiting_safe_reissue",
    );
  }

  const stream = await openReceiptFileStream(supabaseAdmin, storageKey);

  if (!stream) {
    throw new Error("The stored receipt file is missing.");
  }

  const suffix = factsVersion > 1 ? `-v${factsVersion}` : "";

  return new NextResponse(stream, {
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": `attachment; filename="receipt-${receiptNumber}${suffix}.pdf"`,
      "content-length": String(byteSize),
      "content-type": "application/pdf",
      etag: `"${sha256}"`,
    },
  });
}

export async function GET_DONOR_RECEIPT_FILE(
  request: NextRequest,
  context: DonorReceiptFileRouteContext,
): Promise<NextResponse> {
  try {
    const { client: supabaseAdmin, error: adminError } = getAdminClient();

    if (!supabaseAdmin) {
      return NextResponse.json({ error: adminError }, { status: 503 });
    }

    const auth = await getAuthContext(request);
    requireAuth(auth);

    if (!hasContextRoleClass(auth, "donor")) {
      throw notFound();
    }

    return await downloadOwnReceiptFile(supabaseAdmin, auth, context);
  } catch (error) {
    return toErrorResponse(error, "Failed to download the receipt file.");
  }
}
