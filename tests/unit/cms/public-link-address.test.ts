import * as designations from "@asym/lib/payments/checkout-designations";
import { describe, expect, it } from "vitest";

describe("a stored link is drawn as the address the parse step judged", () => {
  it.each([
    ["a site path", "/about-us", "/about-us"],
    [
      "a site path with a query and an anchor",
      "/give?fund=a#top",
      "/give?fund=a#top",
    ],
    ["a site path with a dot segment", "/workers/../about-us", "/about-us"],
    ["https: with no host", "https:team", "/team"],
    ["https: with no host and a dot", "https:./team", "/team"],
    ["https: with no host and two dots", "https:../team", "/team"],
    ["https: with one slash", "https:/team", "/team"],
    ["an anchor", "#ways-to-give", "#ways-to-give"],
    [
      "an https address",
      "https://example.org/partners",
      "https://example.org/partners",
    ],
    [
      "an http address",
      "http://partner.example/team",
      "http://partner.example/team",
    ],
    ["a mail address", "mailto:hello@example.org", "mailto:hello@example.org"],
    ["a telephone number", "tel:+15555550100", "tel:+15555550100"],
  ])("draws %s (%s) as %s", (_label, href, drawn) => {
    expect(designations.readPublicLinkAddress(href)).toBe(drawn);
  });

  it.each([
    ["a script", "javascript:alert(1)"],
    ["a data address", "data:text/html,<b>x</b>"],
    ["a name with no slash", "team"],
    ["a protocol-relative address", "//evil.example/give"],
    ["a protocol-relative address with a backslash", "/\\evil.example/give"],
    ["an address with a user name", "https://user@evil.example/"],
    ["an address with no host", "https://"],
    ["nothing", ""],
    ["a value that is not text", 42],
  ])("draws no link for %s", (_label, href) => {
    expect(designations.readPublicLinkAddress(href)).toBeNull();
  });

  it.each(["https:team", "https:./team", "/about-us", "/workers/../about-us"])(
    "draws %s at the page path the parse step recorded",
    (href) => {
      const drawn = designations.readPublicLinkAddress(href);
      const recorded = designations.inspectCoreAddressCandidate(href);
      expect(recorded.host).toBeNull();
      expect(recorded.internalPagePaths).toContain(drawn);
    },
  );
});
