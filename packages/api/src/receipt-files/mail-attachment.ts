import { receiptFileMayBeReleased } from "./publication";
import { ApiHttpError } from "../shared/http-errors";
import {
  readReceiptFile,
  receiptFileSha256,
  RECEIPT_FILE_MAX_BYTES,
} from "../storage/receipt-file-store";

import type { MailAttachment, MailSubmission } from "../email/gateway";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export function receiptFileUnavailable() {
  return new ApiHttpError(
    409,
    "The current receipt PDF is not ready. No email was sent.",
    undefined,
    "receipt_file_not_ready",
  );
}

type ReceiptSource = {
  tenantId: string;
  id: string;
  donationId: string;
  donorId: string | null;
};

export async function currentReceiptAttachment(
  client: AdminSupabaseClient,
  gift: ReceiptSource,
) {
  const posted = await client
    .from("posted_gifts")
    .select("id")
    .eq("tenant_id", gift.tenantId)
    .eq("donation_id", gift.donationId)
    .eq("staged_gift_id", gift.id)
    .maybeSingle();
  if (posted.error) throw new Error("Failed to read the posted gift.");
  if (!posted.data?.id) throw receiptFileUnavailable();
  const facts = await client
    .from("gift_receipt_facts")
    .select("id, donor_id, receipt_number, facts_version, lines_snapshot")
    .eq("tenant_id", gift.tenantId)
    .eq("posted_gift_id", posted.data.id)
    .order("facts_version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (facts.error) throw new Error("Failed to read the current receipt facts.");
  if (!facts.data?.id || facts.data.donor_id !== gift.donorId)
    throw receiptFileUnavailable();
  const file = await client
    .from("gift_receipt_files")
    .select("id, status, storage_key, sha256, byte_size")
    .eq("tenant_id", gift.tenantId)
    .eq("facts_id", facts.data.id)
    .order("template_version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (file.error) throw new Error("Failed to read the current receipt file.");
  const row = file.data;
  if (
    row?.status !== "ready" ||
    !row.sha256 ||
    !row.storage_key ||
    row.byte_size <= 0 ||
    row.byte_size > RECEIPT_FILE_MAX_BYTES
  )
    throw receiptFileUnavailable();
  if (
    !(await receiptFileMayBeReleased(
      client,
      gift.tenantId,
      row.storage_key,
      facts.data.lines_snapshot,
    ))
  ) {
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
    bytes.length !== row.byte_size ||
    receiptFileSha256(bytes) !== row.sha256
  )
    throw receiptFileUnavailable();
  const version =
    facts.data.facts_version > 1 ? `-v${facts.data.facts_version}` : "";
  const attachment: MailAttachment = {
    filename: `receipt-${facts.data.receipt_number}${version}.pdf`,
    contentType: "application/pdf",
    content: bytes,
  };
  return { id: String(row.id), attachment };
}

export async function receiptMailPayload(
  client: AdminSupabaseClient,
  gift: ReceiptSource,
  submission: MailSubmission,
) {
  try {
    const file = await currentReceiptAttachment(client, gift);
    return { attachment: file.attachment };
  } catch (error) {
    if (!(error instanceof ApiHttpError)) throw error;
    const find = () =>
      client
        .from("email_send_logs")
        .select("id,idempotency_key,status,metadata")
        .eq("tenant_id", gift.tenantId)
        .eq("staged_gift_id", gift.id)
        .eq("purpose", submission.purpose)
        .eq("source_kind", submission.source.kind)
        .eq("source_id", submission.source.id);
    const exact = submission.resendOf
      ? submission.submissionKey + "/resend/" + submission.resendOf
      : !submission.followUp
        ? submission.submissionKey
        : null;
    let query = find();
    if (exact) query = query.eq("idempotency_key", exact);
    const read = (q: typeof query) =>
      q
        .order("requested_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();
    let row = await read(query);
    while (!exact && row.data) {
      const child = await read(find().eq("resend_of", row.data.id));
      if (child.error)
        throw new Error("Could not read the receipt delivery history.");
      if (!child.data) break;
      row = child;
    }
    if (row.error)
      throw new Error("Could not read the receipt delivery history.");
    const attempt = row.data;
    if (
      !attempt ||
      ["failed", "not_sent", "suppressed"].includes(attempt.status)
    )
      throw error;
    if (
      ["pending", "submitting"].includes(attempt.status) &&
      typeof attempt.metadata === "object" &&
      attempt.metadata !== null &&
      "receipt_attachment_version" in attempt.metadata
    )
      throw error;
    return { existingKey: attempt.idempotency_key };
  }
}
