import { describe, expect, it } from "vitest";

import {
  buildPageAddressMap,
  isValidPublicPageAddress,
  pageAddressFromParts,
  resolvePageAddress,
  resolvePageTrail,
} from "../../../apps/admin/src/cms/page-address";

const ABOUT = "11111111-1111-4111-8111-111111111111";
const MINISTRY = "22222222-2222-4222-8222-222222222222";
const TEAM = "33333333-3333-4333-8333-333333333333";
const HOME = "44444444-4444-4444-8444-444444444444";

describe("pageAddressFromParts", () => {
  it("maps home to root and combines parent paths with own segment", () => {
    expect(pageAddressFromParts("home")).toBe("/");
    expect(pageAddressFromParts("about")).toBe("/about");
    expect(pageAddressFromParts("team", "/about")).toBe("/about/team");
    expect(pageAddressFromParts("team", "/about/ministry")).toBe(
      "/about/ministry/team",
    );
    expect(pageAddressFromParts("team", "/about/")).toBe("/about/team");
    expect(pageAddressFromParts("hello world")).toBe("/hello%20world");
    expect(pageAddressFromParts("a/b")).toBe("/a/b");
  });

  it("returns null for empty segments or home as a parent", () => {
    expect(pageAddressFromParts("")).toBeNull();
    expect(pageAddressFromParts("   ")).toBeNull();
    expect(pageAddressFromParts("team", "/")).toBeNull();
  });
});

describe("resolvePageAddress", () => {
  const tree = new Map([
    [HOME, { id: HOME, slug: "home", parentPage: null, title: "Home" }],
    [ABOUT, { id: ABOUT, slug: "about", parentPage: null, title: "About" }],
    [
      MINISTRY,
      { id: MINISTRY, slug: "ministry", parentPage: ABOUT, title: "Ministry" },
    ],
    [TEAM, { id: TEAM, slug: "team", parentPage: MINISTRY, title: "Team" }],
  ]);

  it("derives full addresses across nested parents from a map or populated objects", () => {
    expect(resolvePageAddress(tree.get(HOME), tree)).toBe("/");
    expect(resolvePageAddress(tree.get(ABOUT), tree)).toBe("/about");
    expect(resolvePageAddress(tree.get(TEAM), tree)).toBe(
      "/about/ministry/team",
    );
    expect(
      resolvePageAddress({
        slug: "team",
        parentPage: { slug: "ministry", parentPage: { slug: "about" } },
      }),
    ).toBe("/about/ministry/team");
  });

  it("returns null instead of a top-level fallback when a parent cannot be resolved or forms a cycle", () => {
    expect(resolvePageAddress({ slug: "team", parentPage: ABOUT })).toBeNull();
    expect(
      resolvePageAddress({ slug: "orphan", parentPage: HOME }, tree),
    ).toBeNull();

    const loop = new Map([
      [ABOUT, { id: ABOUT, slug: "about", parentPage: TEAM }],
      [TEAM, { id: TEAM, slug: "team", parentPage: ABOUT }],
    ]);

    expect(resolvePageAddress(loop.get(ABOUT), loop)).toBeNull();
  });
});

describe("buildPageAddressMap and resolvePageTrail", () => {
  it("builds addresses and ordered ancestor trails without including home or self", () => {
    const pages = [
      { id: HOME, slug: "home", parentPage: null, title: "Home" },
      { id: ABOUT, slug: "about", parentPage: null, title: "About" },
      {
        id: MINISTRY,
        slug: "ministry",
        parentPage: ABOUT,
        title: "Ministry",
      },
      { id: TEAM, slug: "team", parentPage: MINISTRY, title: "Team" },
    ];

    const addresses = buildPageAddressMap(pages);
    expect(addresses.get(HOME)).toBe("/");
    expect(addresses.get(ABOUT)).toBe("/about");
    expect(addresses.get(MINISTRY)).toBe("/about/ministry");
    expect(addresses.get(TEAM)).toBe("/about/ministry/team");

    const byId = new Map(pages.map((page) => [page.id, page]));
    expect(resolvePageTrail(pages.at(3), byId)).toEqual([
      { id: ABOUT, title: "About", path: "/about" },
      { id: MINISTRY, title: "Ministry", path: "/about/ministry" },
    ]);
    expect(resolvePageTrail(pages.at(1), byId)).toEqual([]);
  });
});

describe("isValidPublicPageAddress", () => {
  it("accepts multi-segment addresses and reserved words below permitted prefixes", () => {
    expect(isValidPublicPageAddress("/")).toBe(true);
    expect(isValidPublicPageAddress("/about")).toBe(true);
    expect(isValidPublicPageAddress("/about/team")).toBe(true);
    expect(isValidPublicPageAddress("/about/admin")).toBe(true);
    expect(isValidPublicPageAddress("/a/b/c/d/e/f/g/h/i/j")).toBe(true);
  });

  it("rejects reserved prefixes, over-deep paths and overlong paths", () => {
    expect(isValidPublicPageAddress("/admin")).toBe(false);
    expect(isValidPublicPageAddress("/admin/team")).toBe(false);
    expect(isValidPublicPageAddress("/give/team")).toBe(false);
    expect(isValidPublicPageAddress("/missionaries/team")).toBe(false);
    expect(isValidPublicPageAddress("/a/b/c/d/e/f/g/h/i/j/k")).toBe(false);
    expect(isValidPublicPageAddress(`/${"a".repeat(81)}`)).toBe(false);
    expect(
      isValidPublicPageAddress(
        `/${"a".repeat(70)}/${"b".repeat(70)}/${"c".repeat(60)}`,
      ),
    ).toBe(false);
  });
});
