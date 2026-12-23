import { isReservedPublicPageSlug } from "@asym/lib/cms/public-page";
import {
  NON_PAGE_FIRST_SEGMENTS,
  readCoreLinkTargets,
} from "@asym/lib/payments/checkout-designations";
import { describe, expect, it } from "vitest";

import { normalizeSitePagePath } from "../../../apps/admin/src/cms/publish-serializer";

const NO_HOSTS: ReadonlySet<string> = new Set();

const pagePathsOf = (name: string) =>
  readCoreLinkTargets(`/${name}`, NO_HOSTS).pagePaths;

describe("a first segment the TypeScript link parser never reads as a Page path is never a Page address", () => {
  it.each(["about-us", "where-we-work"])(
    "the parser reads the ordinary name %s as a Page path, so the list holds its own refusals (guard)",
    (name) => {
      expect(pagePathsOf(name)).toEqual([`/${name}`]);
    },
  );

  it.each([...NON_PAGE_FIRST_SEGMENTS].sort())(
    "%s: the parser refuses it, Web Studio reserves it and publication refuses it",
    (name) => {
      expect(pagePathsOf(name)).not.toContain(`/${name}`);
      expect(isReservedPublicPageSlug(name)).toBe(true);
      expect(() => normalizeSitePagePath(name)).toThrow(/^Page slug /);
    },
  );
});

describe("give and missionaries as one segment, and donate, are Page addresses; give or missionaries with a deeper segment never is", () => {
  it.each(["give", "missionaries", "donate"])(
    "%s: the parser reads it as a Page path, Web Studio does not reserve it and publication accepts it",
    (name) => {
      expect(pagePathsOf(name)).toEqual([`/${name}`]);
      expect(isReservedPublicPageSlug(name)).toBe(false);
      expect(normalizeSitePagePath(name)).toBe(`/${name}`);
    },
  );

  it.each(["give/monthly", "give/x/y", "missionaries/x", "missionaries/x/y"])(
    "%s: the parser reads no Page path and Web Studio reserves it",
    (slug) => {
      expect(pagePathsOf(slug)).toEqual([]);
      expect(isReservedPublicPageSlug(slug)).toBe(true);
    },
  );

  it("donate/monthly is a Page path and is not reserved", () => {
    expect(pagePathsOf("donate/monthly")).toEqual(["/donate/monthly"]);
    expect(isReservedPublicPageSlug("donate/monthly")).toBe(false);
  });
});
