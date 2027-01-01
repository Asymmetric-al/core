import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { matchesReceipt } from "../../e2e/helpers/one-gift/receipt";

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
});
