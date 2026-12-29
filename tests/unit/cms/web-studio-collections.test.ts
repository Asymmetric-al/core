import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RETIRED_SWITCHES = [
  "CMS_WEB_STUDIO_NATIVE_MEDIA",
  "CMS_WEB_STUDIO_NATIVE_NAVIGATION",
  "CMS_WEB_STUDIO_NATIVE_PAGES",
];

describe("Web Studio collections, with every retired switch still set to false", () => {
  beforeEach(() => {
    vi.resetModules();

    for (const name of RETIRED_SWITCHES) {
      vi.stubEnv(name, "false");
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("offers pages, navigation and media in their groups", async () => {
    const { WEB_STUDIO_COLLECTIONS, WEB_STUDIO_GROUPED_COLLECTIONS } =
      await import("../../../apps/admin/src/cms-ui/web-studio/collections/config");

    expect(WEB_STUDIO_COLLECTIONS.map(({ slug }) => slug)).toEqual([
      "media",
      "navigation",
      "pages",
    ]);
    expect(
      WEB_STUDIO_GROUPED_COLLECTIONS.map(({ id, collections }) => [
        id,
        collections.map(({ slug }) => slug),
      ]),
    ).toEqual([
      ["content", ["pages"]],
      ["site", ["navigation", "media"]],
    ]);
  });

  it("opens each collection in Web Studio's own list and editor", async () => {
    const [{ Pages }, { Navigation }, { Media }] = await Promise.all([
      import("../../../apps/admin/src/cms/collections/pages"),
      import("../../../apps/admin/src/cms/collections/navigation"),
      import("../../../apps/admin/src/cms/collections/media"),
    ]);

    for (const collection of [Pages, Navigation, Media]) {
      expect(
        collection.admin?.components?.views,
        collection.slug,
      ).toMatchObject({
        list: {
          Component: expect.stringMatching(/NativeListView$/) as unknown,
        },
        edit: {
          default: {
            Component: expect.stringMatching(/NativeEdit/) as unknown,
          },
        },
      });
    }
  }, 60_000);

  it("draws one frame around each collection's screens", async () => {
    const { isWebStudioNativeTemplateRoute } =
      await import("../../../apps/admin/src/cms-ui/web-studio/shell/native-routes");

    for (const slug of ["pages", "navigation", "media"]) {
      expect(
        isWebStudioNativeTemplateRoute(`/web-studio/collections/${slug}`),
        slug,
      ).toBe(true);
    }
  });
});
