import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BreadcrumbJsonLd } from "@asym/lib/seo";

function extractJsonLd(markup: string) {
  const match =
    /^<script type="application\/ld\+json">([\s\S]*)<\/script>$/.exec(markup);

  if (!match) {
    throw new Error(`Expected JSON-LD script markup, received: ${markup}`);
  }

  return match[1];
}

describe("JSON-LD components", () => {
  it("escapes script-breaking less-than characters while preserving parsed data", () => {
    const unsafeName = 'Policy </script><script>alert("xss")</script> page';
    const markup = renderToStaticMarkup(
      <BreadcrumbJsonLd items={[{ name: unsafeName, href: "/privacy" }]} />,
    );
    const jsonText = extractJsonLd(markup);

    expect(jsonText).toContain("\\u003c/script>");
    expect(jsonText).toContain("\\u003cscript>");
    expect(jsonText).not.toContain("</script><script>");

    const parsed = JSON.parse(jsonText) as {
      itemListElement: Array<{ name: string; item: string }>;
    };

    expect(parsed.itemListElement[0]?.name).toBe(unsafeName);
    expect(parsed.itemListElement[0]?.item).toMatch(/\/privacy$/);
  });
});
