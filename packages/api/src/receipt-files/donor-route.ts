import {
  getAuthContext,
  hasContextRoleClass,
  requireAuth,
} from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import { NextResponse } from "next/server";
import { z } from "zod";

import { receiptFileMayBeReleased, receiptJsonSchema } from "./publication";
import { resolveDonorPortalContext } from "../donor-portal/service";
import { ApiHttpError, toErrorResponse } from "../shared/http-errors";
import { asString } from "../shared/json-coerce";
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

const postedGiftIdSchema = z.string().regex(UUID_PATTERN);

const positiveNumberSchema = z
  .union([z.number(), z.string().transform(Number)])
  .refine((value) => Number.isFinite(value) && value > 0);

const donorReceiptFactsSchema = z.object({
  id: z.string().refine((value) => value.trim().length > 0),
  facts_version: positiveNumberSchema,
  receipt_number: positiveNumberSchema,
  donor_id: z.string().nullish(),
  lines_snapshot: receiptJsonSchema.optional(),
});

const donorReceiptFileRowSchema = z.object({
  status: z.string().nullish(),
  storage_key: z.string().nullish(),
  sha256: z.string().nullish(),
  byte_size: positiveNumberSchema.nullish().catch(null),
  receipt_file_reissue_pending: z.boolean().nullish(),
});

function notFound() {
  return new ApiHttpError(404, NOT_FOUND);
}

function assertRead(error: { message?: string } | null, message: string) {
  if (error) {
    throw new Error(message);
  }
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
  const parsedFacts = donorReceiptFactsSchema.safeParse(facts.data);

  if (!parsedFacts.success) {
    throw notFound();
  }

  const current = parsedFacts.data;
  const factsId = current.id;
  const factsVersion = current.facts_version;
  const receiptNumber = current.receipt_number;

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
  const parsedFile = donorReceiptFileRowSchema.safeParse(file.data);
  const row = parsedFile.success ? parsedFile.data : null;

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
  const byteSize = row?.byte_size ?? null;

  if (row?.status !== "ready" || !storageKey || !sha256 || byteSize === null) {
    throw new ApiHttpError(409, NOT_READY, undefined, NOT_READY_CODE);
  }

  if (
    !(await receiptFileMayBeReleased(
      supabaseAdmin,
      tenantId,
      storageKey,
      current.lines_snapshot,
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

export function createDonorReceiptFileHandler(readAuth: typeof getAuthContext) {
  return async function GET_DONOR_RECEIPT_FILE(
    request: NextRequest,
    context: DonorReceiptFileRouteContext,
  ): Promise<NextResponse> {
    try {
      const { client: supabaseAdmin, error: adminError } = getAdminClient();

      if (!supabaseAdmin) {
        return NextResponse.json({ error: adminError }, { status: 503 });
      }

      const auth = await readAuth(request);
      requireAuth(auth);

      if (!hasContextRoleClass(auth, "donor")) {
        throw notFound();
      }

      return await downloadOwnReceiptFile(supabaseAdmin, auth, context);
    } catch (error) {
      return toErrorResponse(error, "Failed to download the receipt file.");
    }
  };
}

export const GET_DONOR_RECEIPT_FILE =
  createDonorReceiptFileHandler(getAuthContext);
