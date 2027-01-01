import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  matchesReceipt,
  printedReceipt,
} from "../../e2e/helpers/one-gift/receipt";

describe("WP9 receipt delivery", () => {
  const original = { content: Buffer.from("original") };
  const successor = { content: Buffer.from("correction") };
  const hash = createHash("sha256").update(successor.content).digest("hex");

  it("matches exactly one attachment to the issued receipt", () => {
    expect(matchesReceipt([successor], hash)).toBe(true);
  });

  it("rejects a missing stored file, even with an attachment", () => {
    expect(matchesReceipt([successor], null)).toBe(false);
  });

  it("rejects the original PDF, an absent PDF and extra attachments", () => {
    expect(matchesReceipt([original], hash)).toBe(false);
    expect(matchesReceipt([], hash)).toBe(false);
    expect(matchesReceipt([original, successor], hash)).toBe(false);
  });

  const printed = (html: string) =>
    Buffer.from(
      `%PDF-1.7\n${JSON.stringify({ tag: "gift-receipt-file/tenant/file-2", document_content: html })}\n%%EOF`,
    );

  it("reads the amount and the file's id from the PDF's own bytes", () => {
    expect(
      printedReceipt(
        printed(
          '<dt>Donor</dt>\n<dd>Ada Givens</dd><td class="amount">$70.00</td><dt>Gift amount</dt>\n<dd>$70.00</dd>',
        ),
      ),
    ).toEqual({
      fileId: "file-2",
      donor: "Ada Givens",
      gift: "$70.00",
      lines: ["$70.00"],
    });
  });

  it("refuses a PDF that does not state the gift amount", () => {
    expect(() =>
      printedReceipt(printed("<dt>Donor</dt><dd>Ada Givens</dd>")),
    ).toThrow("Gift amount");
    expect(() => printedReceipt(Buffer.from("%PDF-1.7\n%%EOF"))).toThrow(
      "print job",
    );
  });
});
