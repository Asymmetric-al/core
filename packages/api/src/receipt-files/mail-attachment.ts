import { receiptFileMayBeReleased } from "./publication";
import { ApiHttpError } from "../shared/http-errors";
import {
  readReceiptFile,
  receiptFileSha256,
  RECEIPT_FILE_MAX_BYTES,
} from "../storage/receipt-file-store";

import type { MailAttachment } from "../email/gateway";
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
