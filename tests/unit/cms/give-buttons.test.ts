import { describe, expect, it } from "vitest";
import { z } from "zod";

import { serializePublishedPageLike } from "../../../apps/admin/src/cms/preview/serialize-published-page";
import { serializePageForPublish } from "../../../apps/admin/src/cms/publish-serializer";
import { PAGE_STARTERS } from "../../../apps/admin/src/cms/starters";
import { serializePublicPage } from "../../../packages/api/src/cms/public/serializer";

import type { PageStarter } from "../../../apps/admin/src/cms/starters";
import type { PageFamily } from "../../../apps/admin/src/cms/tenancy/page-rules";

type PageLayout = ReturnType<PageStarter["layout"]>;

const WORKER = "66666666-6666-4666-8666-666666666666";
const FUND = "77777777-7777-4777-8777-777777777777";

const SUBJECTS = {
  standard: { missionaryId: null, fundId: null },
  missionary: { missionaryId: WORKER, fundId: null },
  project: { missionaryId: null, fundId: FUND },
} as const satisfies Record<
  PageFamily,
  { missionaryId: string | null; fundId: string | null }
>;

const STARTER_ADDRESS = {
  standard: "/#support-our-ministry",
  missionary: `/checkout?missionary_id=${WORKER}`,
  project: `/checkout?fund_id=${FUND}`,
} as const satisfies Record<PageFamily, string>;

const layoutSchema = z.array(
  z.looseObject({
    primaryCtaHref: z.string().nullish(),
    buttonHref: z.string().nullish(),
  }),
);

function buttonAddresses(layout: unknown) {
  return layoutSchema
    .parse(layout)
    .flatMap((block) =>
      "primaryCtaHref" in block || "buttonHref" in block
        ? [block.primaryCtaHref ?? block.buttonHref ?? null]
        : [],
    );
}

function pageOf(family: PageFamily, layout: PageLayout) {
  return {
    id: "88888888-8888-4888-8888-888888888888",
    title: "A page",
    slug: "a-page",
    family,
    ...SUBJECTS[family],
    layout,
  };
}

function published(family: PageFamily, layout: PageLayout) {
  return serializePageForPublish(pageOf(family, layout), {
    mediaAltById: new Map(),
    sitePagePaths: new Map(),
  });
}

function everyReading(family: PageFamily, layout: PageLayout) {
  const pageType = family === "missionary" ? "missionary_giving" : family;

  return {
    preview: buttonAddresses(
      serializePublishedPageLike(pageOf(family, layout)).layout,
    ),
    publish: buttonAddresses(published(family, layout).body.blocks),
    contract: buttonAddresses(
      serializePublicPage(
        { operationalTenantId: "tenant", cmsTenantId: 7, siteId: null },
        { ...pageOf(family, layout), pageType },
      ).layout,
    ),
  };
}

function buttons(label: string, href: string): PageLayout {
  return [
    {
      blockType: "hero",
      headline: "Hero",
      primaryCtaLabel: label,
      primaryCtaHref: href,
    },
    {
      blockType: "call-to-action",
      headline: "Call",
      buttonLabel: label,
      buttonHref: href,
    },
  ];
}

describe("FR-80: a page's Give buttons lead to a place that exists, the same in the preview and once published", () => {
  it.each(PAGE_STARTERS)(
    "sends both buttons of an untouched $key page to the same place, previewed or published",
    (starter) => {
      const address = STARTER_ADDRESS[starter.family];
      const both = [address, address];

      expect(everyReading(starter.family, starter.layout())).toEqual({
        preview: both,
        publish: both,
        contract: both,
      });
    },
  );

  it.each(["missionary", "project"] as const)(
    "keeps a button the editor renamed or pointed elsewhere on a %s page",
    (family) => {
      for (const [label, href] of [
        ["Give", "/about"],
        ["Donate", "/give"],
        ["give", "/give"],
        ["GIVE", "/give"],
        ["Give monthly", "https://example.org/monthly"],
      ] as const) {
        const both = [href, href];

        expect(everyReading(family, buttons(label, href)), label).toEqual({
          preview: both,
          publish: both,
          contract: both,
        });
      }
    },
  );

  it("records the worker an untouched missionary page's buttons name, and no page at /give", () => {
    const starter = PAGE_STARTERS.find(({ family }) => family === "missionary");
    const page = published("missionary", starter?.layout() ?? []);

    expect(page.referencedWorkerIds).toEqual([WORKER]);
    expect(page.referencedFundIds).toEqual([]);
    expect(page.referencedPagePaths).toEqual([]);
  });

  it("records that an untouched standard page leads to the home page, unless it is the home page", () => {
    const starter = PAGE_STARTERS.find(({ family }) => family === "standard");
    const layout = starter?.layout() ?? [];

    expect(published("standard", layout).referencedPagePaths).toEqual(["/"]);
    expect(
      serializePageForPublish(
        { ...pageOf("standard", layout), slug: "home" },
        { mediaAltById: new Map(), sitePagePaths: new Map() },
      ).referencedPagePaths,
    ).toEqual([]);
  });
});
