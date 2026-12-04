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
      expect(() => normalizeSitePagePath(name)).toThrow();
    },
  );
});
