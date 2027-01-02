import { describe, expect, it } from "vitest";

import { describeCopyPlacement } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PageCopyMenu";

import type { SitePageSummary } from "../../../../apps/admin/src/cms-ui/web-studio/pages/shared/page-tree-model";

const SITE_PAGES: readonly SitePageSummary[] = [
  {
    id: "p-about",
    title: "About",
    slug: "about",
    family: "standard",
    parentPage: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  {
    id: "p-ministry",
    title: "Ministry",
    slug: "ministry",
    family: "standard",
    parentPage: "p-about",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
];

describe("describeCopyPlacement", () => {
  it("builds the full nested address under the original page's parent", () => {
    const placement = describeCopyPlacement({
      parentPage: "p-ministry",
      slug: "team-story",
      pages: SITE_PAGES,
    });

    expect(placement).toEqual({
      parentTitle: "Ministry",
      parentAddress: "/about/ministry",
      fullAddress: "/about/ministry/team-story",
      locationNote: "The copy stays below “Ministry” (/about/ministry).",
      parentNeedsPublishing: false,
    });
  });

  it("handles top-level copies cleanly", () => {
    const placement = describeCopyPlacement({
      parentPage: null,
      slug: "team-story",
      pages: SITE_PAGES,
    });

    expect(placement).toEqual({
      parentTitle: null,
      parentAddress: null,
      fullAddress: "/team-story",
      locationNote: null,
      parentNeedsPublishing: false,
    });
  });

  it("uses the parent’s live address when its draft was renamed and warns when the parent is unpublished", () => {
    const renamedPages: readonly SitePageSummary[] = [
      {
        id: "p-about",
        title: "About",
        slug: "who-we-are",
        family: "standard",
        parentPage: null,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "p-ministry",
        title: "Ministry",
        slug: "ministry",
        family: "standard",
        parentPage: "p-about",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    const liveParent = describeCopyPlacement({
      parentPage: "p-ministry",
      slug: "team-story",
      pages: renamedPages,
      parentLivePath: "/about/ministry",
      parentPublicationStatus: "ready",
    });

    expect(liveParent).toEqual({
      parentTitle: "Ministry",
      parentAddress: "/about/ministry",
      fullAddress: "/about/ministry/team-story",
      locationNote: "The copy stays below “Ministry” (/about/ministry).",
      parentNeedsPublishing: false,
    });

    const unpublishedParent = describeCopyPlacement({
      parentPage: "p-ministry",
      slug: "team-story",
      pages: renamedPages,
      parentLivePath: null,
      parentPublicationStatus: "ready",
    });

    expect(unpublishedParent).toEqual({
      parentTitle: "Ministry",
      parentAddress: null,
      fullAddress: null,
      locationNote:
        "The copy stays below “Ministry”. Publish “Ministry” first before publishing this copy.",
      parentNeedsPublishing: true,
    });
  });
});
