import { describe, expect, it } from "vitest";

import { siteConfigShared } from "../../../../packages/config/site-shared";
import { pageMetadata } from "../../../../packages/lib/seo/metadata";

describe("checkout page preview", () => {
  it("describes the recipient and amount and preserves checkout privacy", () => {
    const checkout = pageMetadata.checkout;
    expect(checkout.description).toMatch(/recipient and amount/i);
    expect(checkout.robots).toEqual({ index: false, follow: false });
    expect(JSON.stringify([checkout, siteConfigShared.keywords])).not.toMatch(
      /100%|tax.deductible|501c3/i,
    );
  });

  it("keeps no preview for a deleted sample page", () => {
    expect(Object.keys(pageMetadata).sort()).toEqual([
      "checkout",
      "cookies",
      "privacy",
      "terms",
    ]);
  });
});
