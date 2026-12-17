import { z } from "zod";
import { renderToStaticMarkup } from "react-dom/server";
import { assert, describe, expect, it } from "vitest";

import * as seo from "@asym/lib/seo";
import CookiePolicyPage from "../../../../apps/donor/app/(public)/(solid)/cookies/page";
import PrivacyPolicyPage from "../../../../apps/donor/app/(public)/(solid)/privacy/page";
import TermsOfServicePage from "../../../../apps/donor/app/(public)/(solid)/terms/page";

function extractJsonLd(markup: string) {
  const match =
    /^<script type="application\/ld\+json">([\s\S]*)<\/script>$/.exec(markup);

  if (!match) {
    throw new Error(`Expected JSON-LD script markup, received: ${markup}`);
  }

  return match[1];
}

describe("JSON-LD components", () => {
  it("drops DonateActionJsonLd and every other unused JSON-LD export", () => {
    expect("DonateActionJsonLd" in seo).toBe(false);
    expect("OrganizationJsonLd" in seo).toBe(false);
    expect("WebsiteJsonLd" in seo).toBe(false);
    expect("WebPageJsonLd" in seo).toBe(false);
    expect("ItemListJsonLd" in seo).toBe(false);
  });

  it("escapes script-breaking less-than characters while using the caller-supplied origin instead of Core's demo URL", () => {
    const unsafeName = 'Policy </script><script>alert("xss")</script> page';

    const BreadcrumbJsonLd = seo.BreadcrumbJsonLd as (props: {
      origin: string;
      items: { name: string; href: string }[];
    }) => React.ReactElement;

    const markup = renderToStaticMarkup(
      <BreadcrumbJsonLd
        origin="https://harbor.example.org"
        items={[{ name: unsafeName, href: "/privacy" }]}
      />,
    );

    const jsonText = extractJsonLd(markup);

    expect(jsonText).toContain("\\u003c/script>");
    expect(jsonText).toContain("\\u003cscript>");
    expect(jsonText).not.toContain("</script><script>");
    expect(jsonText).not.toContain("givehope.org");

    assert.isDefined(jsonText);

    const parsed = z
      .object({
        itemListElement: z.array(
          z.object({ name: z.string(), item: z.string() }),
        ),
      })
      .parse(JSON.parse(jsonText));

    expect(parsed.itemListElement[0]?.name).toBe(unsafeName);
    expect(parsed.itemListElement[0]?.item).toBe(
      "https://harbor.example.org/privacy",
    );
  });

  it("legal pages emit no JSON-LD breadcrumb script and never name Core's demo URL", () => {
    for (const Page of [
      PrivacyPolicyPage,
      TermsOfServicePage,
      CookiePolicyPage,
    ]) {
      const markup = renderToStaticMarkup(<Page />);
      expect(markup).not.toContain("application/ld+json");
      expect(markup).not.toContain("givehope.org");
    }
  });
});
