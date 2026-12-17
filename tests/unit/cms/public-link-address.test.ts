import * as designations from "@asym/lib/payments/checkout-designations";
import { assert, describe, expect, it } from "vitest";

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
    // oxlint-disable-next-line eslint/no-script-url -- AL-2728: readPublicLinkAddress must return null for this stored script URL.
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

describe("a site path that a browser would read as another host is not drawn", () => {
  it.each([
    ["a dot segment before a double slash", "/team/..//partner.example/give"],
    ["an encoded dot segment", "/team/%2e%2e//partner.example/give"],
    [
      "an encoded dot segment in capitals",
      "/team/%2E%2E//partner.example/give",
    ],
    ["one dot then two", "/./..//partner.example/give"],
    ["two dot segments", "/a/b/../..//partner.example/give"],
    ["a backslash after the dot segment", "/team/..\\/partner.example/give"],
    [
      "a backslash pair after the dot segment",
      "/team/..\\\\partner.example/give",
    ],
    ["https: with no host", "https:/team/..//partner.example/give"],
    [
      "https: with no host and an encoded dot",
      "https:team/%2e%2e//partner.example/give",
    ],
  ])("%s (%s)", (_label, href) => {
    expect(designations.readPublicLinkAddress(href)).toBeNull();
  });

  it.each([
    "/team/..//partner.example/give",
    "/team/%2e%2e//partner.example/give",
  ])(
    "%s: the parse step records it as no host and no page path, so only the reader can refuse it",
    (href) => {
      const recorded = designations.inspectCoreAddressCandidate(href);
      expect(recorded.host).toBeNull();
      expect(recorded.internalPagePaths).toEqual([]);
      expect(recorded.unreadable).toBe(false);
    },
  );
});

describe("an outside address is drawn as it was parsed, at the host the parse step judged", () => {
  it.each([
    ["http: with one slash", "http:/checkout", "http://checkout/"],
    ["http: with no slash", "http:checkout/give", "http://checkout/give"],
    [
      "an address in capitals",
      "HTTP://Partner.Example/team",
      "http://partner.example/team",
    ],
    [
      "an address with a backslash",
      "https:\\\\partner.example\\team",
      "https://partner.example/team",
    ],
  ])("%s (%s) is drawn as %s", (_label, href, drawn) => {
    expect(designations.readPublicLinkAddress(href)).toBe(drawn);
  });

  it.each([
    "http:/checkout",
    "http:checkout/give",
    "https://example.org/partners",
    "HTTP://Partner.Example/team",
    "https:\\\\partner.example\\team",
  ])("%s is drawn at the host the parse step recorded", (href) => {
    const drawn = designations.readPublicLinkAddress(href);
    const recorded = designations.inspectCoreAddressCandidate(href);
    expect(drawn).not.toBeNull();
    assert.isNotNull(drawn);
    expect(new URL(drawn).hostname).toBe(recorded.host);
    expect(new URL(drawn, "http://own.example").hostname).toBe(recorded.host);
  });
});
