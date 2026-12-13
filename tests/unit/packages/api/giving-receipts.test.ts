import { formatMoney, MoneyError } from "@asym/api/money";
import { describe, expect, it } from "vitest";

import { buildDonationReceiptEmail } from "../../../../packages/api/src/giving/receipts";

describe("giving receipts", () => {
  it("renders deterministic donation receipt content and idempotency key", () => {
    const receipt = buildDonationReceiptEmail({
      amount: 2551,
      currency: "usd",
      donationId: "donation-1",
      donorName: "Ada <Lovelace>",
      receiptDate: new Date("2026-05-12T00:00:00.000Z"),
      stagedGiftId: "staged-gift-1",
      tenantId: "tenant-1",
    });

    expect(receipt.idempotencyKey).toBe(
      "donation-receipt/tenant-1/donation-1/staged-gift-1",
    );
    expect(
      receipt.subject,
      "the donation receipt must preserve fractional dollars",
    ).toContain("$25.51");
    expect(receipt.text).toContain("Ada <Lovelace>");
    expect(receipt.html).toContain("Ada &lt;Lovelace&gt;");
    expect(receipt.html).toContain("Donation ID");
  });

  it.each([
    ["usd", 10_000, "$100.00"],
    ["USD", 2551, "$25.51"],
    ["jpy", 10_000, "¥10,000"],
    ["JPY", 10_000, "¥10,000"],
    ["kwd", 10_000, "KWD\u00a010.000"],
    ["KWD", 10_000, "KWD\u00a010.000"],
  ] as const)(
    "formats %s minor units %i using ISO-4217 currency precision (%s)",
    (currency, amount, expected) => {
      const receipt = buildDonationReceiptEmail({
        amount,
        currency,
        donationId: "donation-1",
        donorName: "Ada Lovelace",
        receiptDate: new Date("2026-05-12T00:00:00.000Z"),
        stagedGiftId: "staged-gift-1",
        tenantId: "tenant-1",
      });

      expect(expected).toBe(formatMoney(amount, currency, "en-US"));
      expect(receipt.subject).toBe(`Your donation receipt for ${expected}`);
      expect(receipt.html).toContain(`<strong>${expected}</strong>`);
      expect(receipt.text).toContain(`your gift of ${expected} on`);
    },
  );

  it("rejects unknown currencies and non-integer minor units consistently with money foundation", () => {
    const base = {
      amount: 10_000,
      currency: "usd",
      donationId: "donation-1",
      donorName: "Ada Lovelace",
      receiptDate: new Date("2026-05-12T00:00:00.000Z"),
      stagedGiftId: "staged-gift-1",
      tenantId: "tenant-1",
    };

    expect(() =>
      buildDonationReceiptEmail({ ...base, currency: "zzz" }),
    ).toThrow(MoneyError);
    expect(() => buildDonationReceiptEmail({ ...base, amount: 100.5 })).toThrow(
      MoneyError,
    );
  });
});
