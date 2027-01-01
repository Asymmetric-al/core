import { createHash } from "node:crypto";

import { z } from "zod";

import { requireValue } from "../require-value";

export const digestOf = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

export function matchesReceipt(
  attachments: readonly { content: Buffer }[],
  issuedHash: string | null,
): boolean {
  const [file] = attachments;

  return (
    attachments.length === 1 &&
    file !== undefined &&
    digestOf(file.content) === issuedHash
  );
}

const printJobSchema = z.object({
  tag: z.string(),
  document_content: z.string(),
});

const PRINTED_PDF = /^%PDF-1\.7\n(.*)\n%%EOF$/s;

export function printedReceipt(pdf: Buffer) {
  const job = printJobSchema.parse(
    JSON.parse(
      requireValue(
        PRINTED_PDF.exec(pdf.toString("utf-8"))?.[1],
        "the print job in the PDF",
      ),
    ),
  );

  const said = (term: string) =>
    requireValue(
      new RegExp(`<dt>${term}</dt>\\s*<dd>([^<]*)`).exec(
        job.document_content,
      )?.[1],
      `"${term}" on the receipt`,
    );

  return {
    fileId: requireValue(job.tag.split("/").at(-1), "the file's id"),
    donor: said("Donor"),
    gift: said("Gift amount"),
    lines: [
      ...job.document_content.matchAll(/<td class="amount">([^<]*)<\/td>/g),
    ].map(([, amount]) => amount),
  };
}
