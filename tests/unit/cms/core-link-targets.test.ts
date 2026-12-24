import * as designations from "@asym/lib/payments/checkout-designations";
import { describe, expect, it } from "vitest";

import { CORE_LINK_CASES } from "../acceptance/issue-2680/core-link-cases";

const ownHosts = new Set(designations.CORE_SHARED_HOSTS);

describe("AL-2680 WP7 3b items 12 and 17: one reading of a link on the organization's own site", () => {
  it.each(CORE_LINK_CASES)(
    "reads $href as the SQL reader does",
    ({ href, pagePaths, workerIds, fundIds, unreadable }) => {
      expect(designations.readCoreLinkTargets(href, ownHosts)).toEqual({
        pagePaths,
        workerIds,
        fundIds,
        unreadable: unreadable ?? false,
      });
    },
  );

  it("classifies a link by the host it opens on, so https:/x and https:x stay on the same site while a typed host outside the organization is skipped", () => {
    expect(
      designations.inspectCoreAddressCandidate("https:/x").host,
    ).toBeNull();
    expect(designations.inspectCoreAddressCandidate("https:x").host).toBeNull();
    expect(
      designations.inspectCoreAddressCandidate("http:/partner.example/team")
        .host,
    ).toBe("partner.example");
    expect(
      designations.inspectCoreAddressCandidate("https://site.local/team").host,
    ).toBe("site.local");
  });
});

describe("AL-2671: the page address a visitor opens with a link on this Site", () => {
  const siteHosts = new Set(["hope.example"]);

  it.each([
    ["/team", "/team"],
    ["/team/?utm_source=web#staff", "/team"],
    ["https://hope.example/team", "/team"],
    ["https://HOPE.example:443/in-asia/jl", "/in-asia/jl"],
    ["https:/team", "/team"],
    ["/", "/"],
    ["/home", "/"],
    ["/index", "/"],
    ["/Team", "/Team"],
    ["/Home", "/Home"],
    ["/in-asia/JL", "/in-asia/JL"],
    ["https://hope.example/Team", "/Team"],
    ["/en/team", "/en/team"],
    ["https://second.example/team", null],
    ["https://www.asymmetric.al/pricing", null],
    ["#staff", null],
    ["/checkout?fund_id=1", null],
    ["/Checkout", null],
    ["/funds/clean-water", null],
    ["/not a page", null],
    ["mailto:office@hope.example", null],
    ["", null],
    [null, null],
  ])("%j opens %j", (href, address) => {
    expect(designations.readLinkedPageAddress(href, siteHosts)).toBe(address);
  });
});
