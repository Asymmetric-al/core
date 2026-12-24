import { createHash } from "node:crypto";

import { assert, describe, expect, it } from "vitest";

import { SHARED_NO_FUND_LABEL } from "../../../../../packages/api/src/admin/contribution-shared/fund-display";
import {
  receiptFileLineName,
  receiptFileTemplate,
} from "../../../../../packages/api/src/receipt-files/template";
import type { ReceiptFileInput } from "../../../../../packages/api/src/receipt-files/template";

function versionOneTemplate() {
  const template = receiptFileTemplate(1);
  assert.exists(template);

  return template;
}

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
  it("(e) renders exactly the versions it knows and refuses any other (D-18 AL-578: templates 3 and 4 are now known, so the refused list names 5 instead of 3)", () => {
    expect(receiptFileTemplate(1)).toBeTypeOf("function");
    expect(receiptFileTemplate(2)).toBeTypeOf("function");
    expect(receiptFileTemplate(3)).toBeTypeOf("function");
    expect(receiptFileTemplate(4)).toBeTypeOf("function");

    for (const version of [0, 5, 99, -1, 1.5]) {
      expect(receiptFileTemplate(version), String(version)).toBeNull();
    }
  });

  it("prints a worker line by its frozen public name, or Project when it has none, and both organization phrases, in line order", () => {
    const { html } = versionOneTemplate()(input());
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
    expect(
      receiptFileLineName({
        line_number: 1,
        amount_cents: 1,
        kind: "organization",
        name: " ",
        restriction_class: null,
      }),
    ).toBe(SHARED_NO_FUND_LABEL);
  });

  it("prints the frozen issuer, tax ID, receipt number, donor and address, escaped, with dates in UTC", () => {
    const { html, title } = versionOneTemplate()(input());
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
    const { html, title } = versionOneTemplate()(
      input({ facts_version: 2, fact_reason: "correction" }),
    );

    expect(title).toBe("Corrected receipt 41");
    expect(html).toContain(
      "Version 2. This receipt replaces any earlier receipt for this gift.",
    );
  });

  it("gives the same text for the same facts, whatever the clock", () => {
    const template = versionOneTemplate();
    expect(template(input()).html).toBe(template(input()).html);
    expect(template(input()).html).not.toMatch(/Generated|20\d\d-\d\d-\d\dT/);
  });
});

function templateOf(version: number) {
  const template = receiptFileTemplate(version);

  if (!template) {
    throw new Error(`No template ${version}`);
  }

  return template;
}

const digest = (html: string) =>
  createHash("sha256").update(html).digest("hex");

describe("AL-2681: template 2 for a receipt whose money went back", () => {
  it("leaves template 1's bytes exactly as they were before template 2", () => {
    const v1 = templateOf(1);
    expect(digest(v1(input()).html)).toBe(
      "b14d029f67b309e4784bf1ada97e38f599f6bb7cb7f7196a4757094626e142fc",
    );
    expect(
      digest(
        v1({
          ...input({ facts_version: 2, fact_reason: "correction" }),
          replacesPrior: false,
        }).html,
      ),
    ).toBe("295aa967c42b222a166f40056802dc8761893c81b83f7b1077c6b09a25364b65");
    expect(
      digest(
        v1({
          ...input({
            facts_version: 3,
            fact_reason: "void",
            total_amount_cents: 0,
            tax_deductible_amount_cents: 0,
          }),
          replacesPrior: true,
        }).html,
      ),
    ).toBe("0337112a28090476e042f0f184e9b19f3811234aec2decb767f5e07b974ca03e");
  });

  it("prints the number and version and the net facts, and no replacement sentence without proof of an earlier delivery", () => {
    const { html, title } = templateOf(2)({
      ...input({
        facts_version: 2,
        fact_reason: "refund",
        gift_date: "2026-11-03",
        total_amount_cents: 4200,
        tax_deductible_amount_cents: 4200,
      }),
      replacesPrior: false,
    });

    expect(title).toBe("Receipt after a refund 41");
    expect(html).toContain("<h1>Receipt after a refund</h1>");
    expect(html).toContain("Receipt #41 · Version 2");
    expect(html).not.toContain("replaces");
    expect(html).toContain("November 3, 2026");
    expect(html).toContain("$42.00");
    expect(html).toContain("Mission Org Inc.<br />Tax ID 99-0011223");
    expect(html).toContain("Ada &lt;b&gt;Donor&lt;/b&gt;");
    expect([...html.matchAll(/<tr><td>(.*?)<\/td>/g)].map((m) => m[1])).toEqual(
      [
        "Project",
        "Field partner",
        'Building Fund<div class="phrase">Restricted to this purpose</div>',
        'General Fund<div class="phrase">For the organization&#39;s general work</div>',
      ],
    );
  });

  it("adds the replacement sentence only when the file carries proof of an earlier delivery", () => {
    const template = templateOf(2);
    const facts = input({ facts_version: 3, fact_reason: "worker_restricted" });

    const proved = template({ ...facts, replacesPrior: true }).html;
    const neutral = template(facts).html;

    expect(proved).toContain("Receipt #41 · Version 3");
    expect(proved).toContain(
      "This receipt replaces any earlier receipt for this gift.",
    );
    expect(neutral).toContain("Receipt #41 · Version 3");
    expect(neutral).not.toContain("replaces");
    expect(template({ ...facts, replacesPrior: true }).html).toBe(proved);
  });

  it("refuses a voided version: a void is a withdrawal, never a new receipt", () => {
    const template = templateOf(2);

    expect(() =>
      template({
        ...input({
          facts_version: 2,
          fact_reason: "void",
          total_amount_cents: 0,
          tax_deductible_amount_cents: 0,
        }),
        replacesPrior: true,
      }),
    ).toThrow(/void/i);
  });
});
