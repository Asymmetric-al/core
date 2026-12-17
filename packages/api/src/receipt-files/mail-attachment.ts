import { z } from "zod";

import { receiptFilePublication } from "./publication";
import { readReceiptAttempt } from "../giving/receipt-attempt";
import { ApiHttpError } from "../shared/http-errors";
import { isRecord, isText } from "../shared/json-coerce";
import {
  readReceiptFile,
  receiptFileSha256,
  RECEIPT_FILE_MAX_BYTES,
} from "../storage/receipt-file-store";

import type { ContributionAdjustmentRecord } from "../admin/contribution-shared/effective-values";
import type {
  MailAttachment,
  MailSubmission,
  PostedReceiptFacts,
} from "../email/gateway";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Tables } from "@asym/database/types";

function receiptFileUnavailable() {
  return new ApiHttpError(
    409,
    "The current receipt PDF is not ready. No email was sent.",
    undefined,
    "receipt_file_not_ready",
  );
}

export function correctedReceiptFileUnavailable() {
  return new ApiHttpError(
    409,
    "The correction was applied. Its updated receipt is waiting for a PDF linked to this correction.",
    undefined,
    "corrected_receipt_file_unavailable",
  );
}

export function needsCorrectedReceiptFile(
  adjustments: readonly ContributionAdjustmentRecord[] = [],
) {
  return adjustments.some(
    ({ status, effectiveValues }) =>
      status === "applied" &&
      (effectiveValues.amountCents !== undefined ||
        effectiveValues.designationLines !== undefined ||
        effectiveValues.fundId !== undefined ||
        effectiveValues.missionaryId !== undefined),
  );
}

type ReceiptSource = {
  corrections?: ContributionAdjustmentRecord[];
  tenantId: string;
  id: string;
  donationId: string;
  donorId: string | null;
};

const positiveIntSchema = z
  .union([z.number(), z.string().transform(Number)])
  .refine((value) => Number.isSafeInteger(value) && value > 0);

const trimmedNonEmptyStringSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1));

function isString(value: string | Date | null | undefined): value is string {
  return typeof value === "string";
}

function formatDateColumn(value: string | Date | null | undefined): string {
  if (isString(value)) {
    return value.trim();
  }

  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }

  return "";
}

const FACTS_COLUMNS =
  "id, donor_id, receipt_number, facts_version, fact_reason, donor_legal_name, currency, gift_date, total_amount_cents, lines_snapshot";

const FILE_COLUMNS =
  "id, facts_id, template_version, status, storage_key, sha256, byte_size, receipt_file_reissue_pending, prior_delivery_event_id, prior_delivery_checked_at";

export interface ReceiptTargetPins {
  factsId: string;
  factsVersion: number;
  fileId: string;
  templateVersion: number;
  sha256: string;
}

type FactsRow = Pick<
  Tables<"gift_receipt_facts">,
  | "id"
  | "donor_id"
  | "receipt_number"
  | "facts_version"
  | "fact_reason"
  | "donor_legal_name"
  | "currency"
  | "gift_date"
  | "total_amount_cents"
  | "lines_snapshot"
>;

type FileRow = Pick<
  Tables<"gift_receipt_files">,
  | "id"
  | "status"
  | "storage_key"
  | "sha256"
  | "byte_size"
  | "receipt_file_reissue_pending"
  | "prior_delivery_event_id"
  | "prior_delivery_checked_at"
>;

async function verifiedReceiptPayload(
  client: AdminSupabaseClient,
  gift: ReceiptSource,
  facts: FactsRow,
  row: FileRow | null,
) {
  if (row?.receipt_file_reissue_pending === true) {
    throw new ApiHttpError(
      409,
      "This receipt is being reissued.",
      undefined,
      "receipt_awaiting_safe_reissue",
    );
  }

  const byteSize = Number(row?.byte_size);

  if (
    row?.status !== "ready" ||
    !row.sha256 ||
    row.storage_key !== `${gift.tenantId}/${row.id}.pdf` ||
    !Number.isSafeInteger(byteSize) ||
    byteSize <= 0 ||
    byteSize > RECEIPT_FILE_MAX_BYTES
  ) {
    throw receiptFileUnavailable();
  }

  const publication = await receiptFilePublication(
    client,
    gift.tenantId,
    row.storage_key,
    facts.lines_snapshot,
  );

  if (publication === "unavailable") {
    throw new Error("Could not read receipt storage metadata.");
  }

  if (publication === "missing") {
    throw receiptFileUnavailable();
  }

  if (publication === "withheld") {
    throw new ApiHttpError(
      409,
      "The receipt is waiting for a safe replacement PDF. No email was sent.",
      undefined,
      "receipt_awaiting_safe_reissue",
    );
  }

  const bytes = await readReceiptFile(client, row.storage_key);

  if (
    !bytes ||
    bytes.length !== byteSize ||
    receiptFileSha256(bytes) !== row.sha256
  ) {
    throw receiptFileUnavailable();
  }

  const version = facts.facts_version > 1 ? `-v${facts.facts_version}` : "";

  const attachment: MailAttachment = {
    filename: `receipt-${facts.receipt_number}${version}.pdf`,
    contentType: "application/pdf",
    content: bytes,
  };

  const amountCentsResult = positiveIntSchema.safeParse(
    facts.total_amount_cents,
  );

  const factsVersionResult = positiveIntSchema.safeParse(facts.facts_version);

  const receiptNumberResult = positiveIntSchema.safeParse(facts.receipt_number);

  const donorNameResult = trimmedNonEmptyStringSchema.safeParse(
    facts.donor_legal_name,
  );

  const currencyResult = trimmedNonEmptyStringSchema.safeParse(facts.currency);

  const giftDate = formatDateColumn(facts.gift_date);

  if (
    !amountCentsResult.success ||
    !factsVersionResult.success ||
    !receiptNumberResult.success ||
    !donorNameResult.success ||
    !currencyResult.success ||
    !giftDate
  ) {
    throw receiptFileUnavailable();
  }

  const amountCents = amountCentsResult.data;

  const postedFacts: PostedReceiptFacts = {
    factsId: facts.id,
    factsVersion: factsVersionResult.data,
    receiptNumber: receiptNumberResult.data,
    donorName: donorNameResult.data,
    amountCents,
    currency: currencyResult.data,
    giftDate,
    replacesPrior:
      row.prior_delivery_checked_at !== null &&
      row.prior_delivery_event_id !== null,
  };

  const reissueAmount =
    facts.fact_reason === "worker_restricted" ? amountCents : undefined;

  return {
    attachment,
    factsId: postedFacts.factsId,
    facts: postedFacts,
    reissueAmount,
  };
}

async function currentReceiptPayload(
  client: AdminSupabaseClient,
  gift: ReceiptSource,
  attempt?: { factsId: string | null },
) {
  const posted = await client
    .from("posted_gifts")
    .select("id")
    .eq("tenant_id", gift.tenantId)
    .eq("donation_id", gift.donationId)
    .eq("staged_gift_id", gift.id)
    .maybeSingle();

  if (posted.error) {
    throw new Error("Failed to read the posted gift.");
  }

  if (!posted.data?.id) {
    throw receiptFileUnavailable();
  }

  const facts = await client
    .from("gift_receipt_facts")
    .select(FACTS_COLUMNS)
    .eq("tenant_id", gift.tenantId)
    .eq("posted_gift_id", posted.data.id)
    .order("facts_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (facts.error) {
    throw new Error("Failed to read the current receipt facts.");
  }

  if (!facts.data?.id || facts.data.donor_id !== gift.donorId) {
    throw receiptFileUnavailable();
  }

  if (
    facts.data.fact_reason === "void" ||
    (attempt?.factsId && attempt.factsId !== facts.data.id)
  ) {
    return { superseded: true } as const;
  }

  if (attempt && !attempt.factsId && facts.data.facts_version > 1) {
    const successor = await client
      .from("gift_receipt_facts")
      .select("id")
      .eq("tenant_id", gift.tenantId)
      .eq("posted_gift_id", posted.data.id)
      .in("fact_reason", ["refund", "dispute", "void"])
      .limit(1)
      .maybeSingle();

    if (successor.error) {
      throw new Error("Could not verify receipt supersession.");
    }

    if (successor.data) {
      return { superseded: true } as const;
    }
  }

  const file = await client
    .from("gift_receipt_files")
    .select(FILE_COLUMNS)
    .eq("tenant_id", gift.tenantId)
    .eq("facts_id", facts.data.id)
    .order("template_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (file.error) {
    throw new Error("Failed to read the current receipt file.");
  }

  return await verifiedReceiptPayload(client, gift, facts.data, file.data);
}

function matchesPinnedVersion(stored: number | string, pinned: number) {
  return Number(stored) === pinned;
}

export async function pinnedReceiptPayload(
  client: AdminSupabaseClient,
  gift: ReceiptSource,
  pins: ReceiptTargetPins,
) {
  const facts = await client
    .from("gift_receipt_facts")
    .select(FACTS_COLUMNS)
    .eq("tenant_id", gift.tenantId)
    .eq("id", pins.factsId)
    .maybeSingle();

  if (facts.error) {
    throw new Error("Failed to read the pinned receipt facts.");
  }

  if (
    !facts.data?.id ||
    facts.data.donor_id !== gift.donorId ||
    !matchesPinnedVersion(facts.data.facts_version, pins.factsVersion)
  ) {
    throw receiptFileUnavailable();
  }

  const file = await client
    .from("gift_receipt_files")
    .select(FILE_COLUMNS)
    .eq("tenant_id", gift.tenantId)
    .eq("id", pins.fileId)
    .maybeSingle();

  if (file.error) {
    throw new Error("Failed to read the pinned receipt file.");
  }

  if (
    file.data?.facts_id !== pins.factsId ||
    !matchesPinnedVersion(file.data.template_version, pins.templateVersion) ||
    file.data.sha256 !== pins.sha256
  ) {
    throw receiptFileUnavailable();
  }

  return await verifiedReceiptPayload(client, gift, facts.data, file.data);
}

function pinnedFactsId(metadata: Tables<"email_send_logs">["metadata"]) {
  const value = isRecord(metadata) ? metadata.receipt_facts_id : null;

  return isText(value) && value.length > 0 ? value : null;
}

export async function receiptMailPayload(
  client: AdminSupabaseClient,
  gift: ReceiptSource,
  submission: MailSubmission,
) {
  let attemptLookupKey: string | undefined;

  if (submission.resendOf) {
    attemptLookupKey = `${submission.submissionKey}/resend/${submission.resendOf}`;
  } else if (!submission.followUp) {
    attemptLookupKey = submission.submissionKey;
  }

  const existing = await readReceiptAttempt(
    client,
    gift.tenantId,
    gift.id,
    attemptLookupKey,
  );

  if (submission.takeUp && !existing) {
    throw new Error("The swept delivery could not be found for this receipt.");
  }

  const isRestrictionReissue = Boolean(submission.metadata.restriction_reissue);

  if (existing) {
    const active =
      existing.status === "pending" || existing.status === "submitting";

    const fileRequired =
      isRecord(existing.metadata) &&
      "receipt_attachment_version" in existing.metadata;

    const attempt = active
      ? { factsId: pinnedFactsId(existing.metadata) }
      : undefined;

    if (active && fileRequired && needsCorrectedReceiptFile(gift.corrections)) {
      return {
        existingKey: existing.idempotency_key,
        loadClaimedAttachment: async () => {
          const current = await currentReceiptPayload(client, gift, attempt);

          if ("superseded" in current) {
            throw correctedReceiptFileUnavailable();
          }

          return {
            attachment: current.attachment,
            facts: current.facts,
            reissueAmount: current.reissueAmount,
          };
        },
      };
    }

    if (active && needsCorrectedReceiptFile(gift.corrections)) {
      if (isRestrictionReissue) {
        return { refusal: "corrected_receipt_file_unavailable" as const };
      }

      return {
        existingKey: existing.idempotency_key,
        loadClaimedAttachment: async () => {
          throw correctedReceiptFileUnavailable();
        },
      };
    }

    const nextAttempt = ["failed", "not_sent", "suppressed"].includes(
      existing.status,
    );

    if ((!submission.followUp || !nextAttempt) && !(active && fileRequired)) {
      return { existingKey: existing.idempotency_key };
    }

    if (active && fileRequired) {
      return await currentReceiptPayload(client, gift, attempt);
    }
  }

  if (needsCorrectedReceiptFile(gift.corrections)) {
    if (isRestrictionReissue) {
      return { refusal: "corrected_receipt_file_unavailable" as const };
    }

    throw correctedReceiptFileUnavailable();
  }

  if (isRestrictionReissue) {
    try {
      return await currentReceiptPayload(client, gift);
    } catch (error) {
      if (
        error instanceof ApiHttpError &&
        error.code === "receipt_file_not_ready"
      ) {
        return { refusal: "receipt_file_not_ready" as const };
      }

      throw error;
    }
  }

  return await currentReceiptPayload(client, gift);
}
