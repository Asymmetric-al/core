import { describe, expect, it } from "vitest";

import {
  receiptFileLineName,
  receiptFileTemplate,
  type ReceiptFileInput,
} from "../../../../../packages/api/src/receipt-files/template";

function input(overrides: Partial<ReceiptFileInput["facts"]> = {}) {
  return {
    facts: {
      receipt_number: 41,
      facts_version: 1,
      fact_reason: "initial",
      donor_legal_name: "Ada <b>Donor</b>",
      donor_address: {
        line1: "1 Main Street",
        city: "Springfield",
        state: "IL",
        postal_code: "62701",
        country: "US",
      },
      issuer_legal_name: "Mission Org Inc.",
      issuer_country_code: "US",
      issuer_tax_id: "99-0011223",
      currency: "usd",
      gift_date: "2026-12-01",
      total_amount_cents: 6000,
      tax_deductible_amount_cents: 6000,
      issued_at: "2026-12-01T23:30:00-05:00",
      ...overrides,
    },
    lines: [
      {
        line_number: 3,
        amount_cents: 1000,
        kind: "organization" as const,
        name: "Building Fund",
        restriction_class: "purpose_restricted",
      },
      {
        line_number: 1,
        amount_cents: 2500,
        kind: "worker" as const,
        name: null,
        restriction_class: null,
      },
      {
        line_number: 2,
        amount_cents: 1500,
        kind: "worker" as const,
        name: "Field partner",
        restriction_class: null,
      },
      {
        line_number: 4,
        amount_cents: 1000,
        kind: "organization" as const,
        name: "General Fund",
        restriction_class: "unrestricted",
      },
    ],
  };
}

describe("AL-2681 WP8b P4a: the receipt file's template", () => {
  it("(e) renders exactly the versions it knows and refuses any other", () => {
    expect(receiptFileTemplate(1)).toBeTypeOf("function");
    for (const version of [0, 2, 99, -1, 1.5]) {
      expect(receiptFileTemplate(version), String(version)).toBeNull();
    }
  });

  it("prints a worker line by its frozen public name, or Project when it has none, and both organization phrases, in line order", () => {
    const { html } = receiptFileTemplate(1)!(input());
    const rows = [...html.matchAll(/<tr><td>(.*?)<\/td>/g)].map((m) => m[1]);
    expect(rows).toEqual([
      "Project",
      "Field partner",
      'Building Fund<div class="phrase">Restricted to this purpose</div>',
      'General Fund<div class="phrase">For the organization&#39;s general work</div>',
    ]);
  });

  it("names each kind of line with a fallback and never a blank", () => {
    expect(
      receiptFileLineName({
        line_number: 1,
        amount_cents: 1,
        kind: "worker",
        name: "  ",
        restriction_class: null,
      }),
    ).toBe("Project");
    expect(
      receiptFileLineName({
        line_number: 1,
        amount_cents: 1,
        kind: "fee",
        name: null,
        restriction_class: null,
      }),
    ).toBe("Processing costs");
  });

  it("prints the frozen issuer, tax ID, receipt number, donor and address, escaped, with dates in UTC", () => {
    const { html, title } = receiptFileTemplate(1)!(input());
    expect(title).toBe("Gift receipt 41");
    expect(html).toContain("Mission Org Inc.<br />Tax ID 99-0011223");
    expect(html).toContain("Ada &lt;b&gt;Donor&lt;/b&gt;");
    expect(html).not.toContain("<b>Donor</b>");
    expect(html).toContain("1 Main Street");
    expect(html).toContain("Springfield, IL 62701");
    expect(html).toContain("December 1, 2026");
    expect(html).toContain("December 2, 2026");
    expect(html).toContain("$60.00");
  });

  it("frames a later version as replacing the earlier receipt", () => {
    const { html, title } = receiptFileTemplate(1)!(
      input({ facts_version: 2, fact_reason: "correction" }),
    );
    expect(title).toBe("Corrected receipt 41");
    expect(html).toContain(
      "Version 2. This receipt replaces any earlier receipt for this gift.",
    );
  });

  it("gives the same text for the same facts, whatever the clock", () => {
    const template = receiptFileTemplate(1)!;
    expect(template(input()).html).toBe(template(input()).html);
    expect(template(input()).html).not.toMatch(/Generated|20\d\d-\d\d-\d\dT/);
  });
});

it.each([
  ["JPY", "¥6,000"],
  ["KWD", "KWD 6.000"],
])("prints the recorded %s minor units", (currency, expected) => {
  const { html } = receiptFileTemplate(1)!(
    input({ currency, total_amount_cents: 6000 }),
  );
  expect(html).toContain(expected);
});
