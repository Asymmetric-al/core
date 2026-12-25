import { globSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  isPublicSiteScreen,
  isReservedPublicPageSlug,
} from "@asym/lib/cms/public-page";

const SCREENS = globSync("apps/donor/app/**/page.tsx")
  .map((file) =>
    file
      .replaceAll("\\", "/")
      .replace(/^apps\/donor\/app/, "")
      .replace(/\/page\.tsx$/, "")
      .replaceAll(/\/\([^/]+\)/g, ""),
  )
  .filter((route) => !route.includes("["));

const isForVisitors = (route: string) =>
  !/^\/(?:auth|donor-dashboard|forgot-password|login|no-access|register)(?:\/|$)/.test(
    route,
  ) && !route.endsWith("not-found");

describe("AL-2671 FR-181: the public site's own screens, which a link may open though no page is there", () => {
  it("are exactly the ones the donor app has", () => {
    expect(SCREENS.length).toBeGreaterThan(10);
    expect(SCREENS.filter(isPublicSiteScreen).sort()).toEqual(
      SCREENS.filter(isForVisitors).sort(),
    );
  });

  it("stand at addresses no page can take", () => {
    for (const route of SCREENS.filter(isPublicSiteScreen)) {
      expect(isReservedPublicPageSlug(route), route).toBe(true);
    }
  });
});
