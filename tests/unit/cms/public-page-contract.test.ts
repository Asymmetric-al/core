import { describe, expect, it } from "vitest";

import {
  buildGivingCheckoutHref,
  buildPublicCmsReadCachePolicy,
  buildPublicCmsReadPath,
  normalizePublicCmsPageSlug,
  resolvePublicCmsCtaHref,
  sanitizePublicCmsHref,
} from "@asym/lib/cms/public-page";

describe("public CMS page contract", () => {
  it("normalizes standard page slugs with home fallback", () => {
    expect(normalizePublicCmsPageSlug([" about us ", "", "buen día"])).toBe(
      "about us/buen día",
    );
    expect(normalizePublicCmsPageSlug(undefined)).toBe("home");
  });

  it("builds route paths for each published page-like descriptor", () => {
    expect(
      buildPublicCmsReadPath({
        kind: "page",
        slugSegments: [" about us ", "buen día"],
      }),
    ).toBe("/api/cms/public/pages/about%20us/buen%20d%C3%ADa");

    expect(
      buildPublicCmsReadPath({
        kind: "missionary-giving-page",
        missionaryId: " worker/123 ",
      }),
    ).toBe("/api/cms/public/missionary-pages/worker%2F123");

    expect(
      buildPublicCmsReadPath({
        kind: "project-page",
        slug: "water/well",
      }),
    ).toBe("/api/cms/public/project-pages/water%2Fwell");
  });

  it("centralizes tenant-aware cache policy for public reads", () => {
    expect(
      buildPublicCmsReadCachePolicy(
        { kind: "page", slugSegments: ["About", "Team"] },
        "Alpha.Example.org:443",
      ),
    ).toEqual({
      revalidate: 60,
      tags: [
        "public-cms",
        "public-cms:host:alpha.example.org",
        "public-cms:page:About%2FTeam",
      ],
    });
  });

  it("keeps CMS-authored CTA targets inside safe public URL protocols", () => {
    expect(sanitizePublicCmsHref("/give/monthly")).toBe("/give/monthly");
    expect(sanitizePublicCmsHref("https://example.org/give")).toBe(
      "https://example.org/give",
    );
    // oxlint-disable-next-line no-script-url -- AL-2728: The CMS link sanitizer must refuse the literal script target.
    expect(sanitizePublicCmsHref("javascript:alert(1)")).toBeNull();
    expect(sanitizePublicCmsHref("//evil.example")).toBeNull();
    // Browsers read a backslash after the first slash as a second slash, so
    // this is the same protocol-relative address.
    expect(sanitizePublicCmsHref("/\\evil.example")).toBeNull();
    expect(sanitizePublicCmsHref("/give\\monthly")).toBe("/give\\monthly");
  });

  it("builds giving checkout URLs from CMS references instead of payment facts", () => {
    expect(
      buildGivingCheckoutHref({
        amount: 50,
        frequency: "monthly",
        missionaryId: "123e4567-e89b-42d3-a456-426614174111",
      }),
    ).toBe(
      "/checkout?missionary_id=123e4567-e89b-42d3-a456-426614174111&amount=50&frequency=monthly",
    );
  });

  describe("the one rule for a page's buttons", () => {
    const WORKER = "123e4567-e89b-42d3-a456-426614174111";
    const FUND = "123e4567-e89b-42d3-a456-426614174222";

    const pages = {
      missionary: { pageType: "missionary_giving", missionaryId: WORKER },
      project: { pageType: "project", fundId: FUND },
      standard: { pageType: "standard" },
    } as const;

    const checkout = {
      missionary: `/checkout?missionary_id=${WORKER}`,
      project: `/checkout?fund_id=${FUND}`,
    } as const;

    it.each(["missionary", "project"] as const)(
      "sends an untouched Give button on a %s page to that page's own checkout",
      (family) => {
        expect(
          resolvePublicCmsCtaHref({
            ...pages[family],
            label: "Give",
            rawHref: "/give",
          }),
        ).toBe(checkout[family]);
      },
    );

    it.each(["missionary", "project"] as const)(
      "AL-2671 FR-181: takes a space around Give, or a slash after /give, for the same untouched button on a %s page",
      (family) => {
        for (const [label, rawHref] of [
          ["Give ", "/give"],
          ["Give", "/give/"],
          [" Give", " /give/ "],
        ] as const) {
          expect(
            resolvePublicCmsCtaHref({ ...pages[family], label, rawHref }),
            `${label} ${rawHref}`,
          ).toBe(checkout[family]);
        }
      },
    );

    it.each(["missionary", "project", "standard"] as const)(
      "keeps the name and address an editor chose on a %s page",
      (family) => {
        for (const [label, rawHref, kept] of [
          ["Give", "/about", "/about"],
          ["Donate", "/give", "/give"],
          ["Give monthly", "/give", "/give"],
          ["Give", "/give/monthly", "/give/monthly"],
          ["give", "/give", "/give"],
          ["Give", "/give?fund_id=1", "/give?fund_id=1"],
          ["Give", "https://example.org/give", "https://example.org/give"],
          [null, "/give", "/give"],
          ["Give", "//evil.example", null],
          ["Give", null, null],
        ] as const) {
          expect(
            resolvePublicCmsCtaHref({ ...pages[family], label, rawHref }),
            `${label} ${rawHref}`,
          ).toBe(kept);
        }
      },
    );

    it("gives a standard page no checkout, even when it still holds a worker and a fund", () => {
      expect(
        resolvePublicCmsCtaHref({
          pageType: "standard",
          missionaryId: WORKER,
          fundId: FUND,
          label: "Give",
          rawHref: "/give",
        }),
      ).toBe("/give");
    });
  });
});
