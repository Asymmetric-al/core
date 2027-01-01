import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { beforeAll, afterEach, describe, expect, it, test, vi } from "vitest";
import { resolveConfiguredDonorOrigin } from "../../../apps/admin/src/cms-ui/web-studio/adapters/resolve-donor-origin";
import { getWebStudioCollectionConfig } from "../../../apps/admin/src/cms-ui/web-studio/collections/config";

import {
  buildWebStudioAuthenticatedPreviewPath,
  createWebStudioAuthenticatedPreviewURL,
  buildDonorPreviewPathForPageSlug,
  pagesGeneratePreviewURL,
  resolveDonorOrigin,
} from "../../../apps/admin/src/cms-ui/web-studio/adapters/preview-url";

describe("buildDonorPreviewPathForPageSlug", () => {
  it("maps home slug to root", () => {
    expect(buildDonorPreviewPathForPageSlug("home")).toBe("/");
    expect(buildDonorPreviewPathForPageSlug("")).toBe("/");
  });

  it("encodes path segments and combines a parent path", () => {
    expect(buildDonorPreviewPathForPageSlug("a/b")).toBe("/a/b");
    expect(buildDonorPreviewPathForPageSlug("hello world")).toBe(
      "/hello%20world",
    );
    expect(buildDonorPreviewPathForPageSlug("team", "/about")).toBe(
      "/about/team",
    );
  });
});

describe("pagesGeneratePreviewURL", () => {
  let req: Awaited<ReturnType<typeof createPayloadRequest>>;

  beforeAll(async () => {
    const payload = new BasePayload();
    payload.config = await (
      await import("../../../apps/admin/payload.config")
    ).default;
    req = await createPayloadRequest({ payload });
  });

  it("returns an authenticated Web Studio preview path", () => {
    const url = pagesGeneratePreviewURL(
      { id: 123, slug: "about" },
      { locale: "en", req, token: null },
    );

    expect(url).toBe("/web-studio/preview/pages/123");
  });

  it("falls back to the authenticated collection when the document is unsaved", () => {
    const url = pagesGeneratePreviewURL(
      { slug: "about" },
      { locale: "en", req, token: null },
    );

    expect(url).toBe("/web-studio/collections/pages");
  });

  it("builds authenticated preview URLs for the one pages collection (D-18: WP6 part 2b folds the page-like collections into pages)", () => {
    expect(
      buildWebStudioAuthenticatedPreviewPath({
        collectionSlug: "pages",
        id: "page 1",
      }),
    ).toBe("/web-studio/preview/pages/page%201");

    expect(
      createWebStudioAuthenticatedPreviewURL("pages")(
        { id: "page_1" },
        { locale: "en", req, token: null },
      ),
    ).toBe("/web-studio/preview/pages/page_1");
  });
});

describe("resolveDonorOrigin", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prefers NEXT_PUBLIC_DONOR_URL over DONOR_APP_URL", () => {
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", "https://public.example/");
    vi.stubEnv("DONOR_APP_URL", "https://server-only.example/");
    expect(resolveDonorOrigin()).toBe("https://public.example");
    expect(resolveConfiguredDonorOrigin()).toBe("https://public.example");
  });

  it("falls back to DONOR_APP_URL when NEXT_PUBLIC_DONOR_URL is unset", () => {
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", undefined);
    vi.stubEnv("DONOR_APP_URL", "https://donor-only.example/app/");
    expect(resolveDonorOrigin()).toBe("https://donor-only.example/app");
    expect(resolveConfiguredDonorOrigin()).toBe(
      "https://donor-only.example/app",
    );
  });

  it("uses dev default when neither env is set", () => {
    vi.stubEnv("NEXT_PUBLIC_DONOR_URL", undefined);
    vi.stubEnv("DONOR_APP_URL", undefined);
    expect(resolveDonorOrigin()).toBe("http://127.0.0.1:3000");
    expect(resolveConfiguredDonorOrigin()).toBeNull();
  });
});

test.each(["missionary", "project"] as const)(
  "keeps private preview without inventing a public reader for a %s page (D-18: WP6 part 2b, giving and project pages are pages of a family)",
  (family) => {
    const config = getWebStudioCollectionConfig("pages");
    expect(config.previewMode).not.toBe("none");
    expect(
      config.previewPathForData?.({
        family,
        missionaryId: "missionary",
        slug: "project",
      }) ?? null,
    ).toBeNull();
  },
);

test("gives a standard page its public address, including nested parents, and never guesses an unresolved parent", () => {
  const config = getWebStudioCollectionConfig("pages");
  expect(
    config.previewPathForData?.({ family: "standard", slug: "about" }),
  ).toBe("/about");
  expect(
    config.previewPathForData?.({
      family: "standard",
      slug: "team",
      parentPage: { slug: "about" },
    }),
  ).toBe("/about/team");
  expect(
    config.previewPathForData?.({
      family: "article",
      slug: "update",
      parentPage: { slug: "news", parentPage: { slug: "about" } },
    }),
  ).toBe("/about/news/update");
  expect(
    config.previewPathForData?.({
      family: "standard",
      slug: "team",
      parentPage: "11111111-1111-4111-8111-111111111111",
    }),
  ).toBeNull();
});
