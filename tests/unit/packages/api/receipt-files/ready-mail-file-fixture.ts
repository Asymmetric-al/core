import type { MailWorld } from "../../../../../tests/unit/packages/api/email/mail-gateway-emulation";
import { createHash } from "node:crypto";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

export function readyMailFile(
  gift: { tenantId: string; donationId: string; id: string; donorId: string },
  logs: MailWorld["logs"] = [],
) {
  const pdf = new TextEncoder().encode("%PDF-1.7 stored fixture");
  const key = `${gift.tenantId}/file.pdf`;

  const tables = strictTableClient({
    email_send_logs: logs,
    posted_gifts: [
      {
        tenant_id: gift.tenantId,
        id: "posted",
        donation_id: gift.donationId,
        staged_gift_id: gift.id,
      },
    ],
    gift_receipt_facts: [
      {
        tenant_id: gift.tenantId,
        id: "facts",
        posted_gift_id: "posted",
        donor_id: gift.donorId,
        receipt_number: 1,
        facts_version: 1,
        fact_reason: "initial",
        donor_legal_name: "Ada Lovelace",
        currency: "usd",
        gift_date: "2026-05-01",
        total_amount_cents: 2500,
        lines_snapshot: [{ line_number: 1 }],
      },
    ],
    gift_receipt_files: [
      {
        tenant_id: gift.tenantId,
        id: "file",
        facts_id: "facts",
        status: "ready",
        storage_key: key,
        template_version: 1,
        sha256: createHash("sha256").update(pdf).digest("hex"),
        byte_size: pdf.length,
      },
    ],
  });

  const storage = {
    from: (bucket: string) => ({
      info: async (object: string) => ({
        data:
          bucket === "gift-files" && object === key ? { metadata: {} } : null,
        error: null,
      }),
      download: async (object: string) => ({
        data:
          bucket === "gift-files" && object === key ? new Blob([pdf]) : null,
        error: null,
      }),
    }),
  };

  return { tables, storage };
}
