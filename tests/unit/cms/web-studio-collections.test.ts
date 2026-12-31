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

  it("offers pages, forms, navigation and media in their groups", async () => {
    const { WEB_STUDIO_COLLECTIONS, WEB_STUDIO_GROUPED_COLLECTIONS } =
      await import("../../../apps/admin/src/cms-ui/web-studio/collections/config");

    expect(WEB_STUDIO_COLLECTIONS.map(({ slug }) => slug)).toEqual([
      "forms",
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
      ["content", ["pages", "forms"]],
      ["site", ["navigation", "media"]],
    ]);
  });

  it("opens each collection in Web Studio's own list and editor", async () => {
    const [{ Pages }, { Forms }, { Navigation }, { Media }] = await Promise.all(
      [
        import("../../../apps/admin/src/cms/collections/pages"),
        import("../../../apps/admin/src/cms/collections/forms"),
        import("../../../apps/admin/src/cms/collections/navigation"),
        import("../../../apps/admin/src/cms/collections/media"),
      ],
    );

    for (const collection of [Pages, Forms, Navigation, Media]) {
      const views = collection.admin?.components?.views;

      expect(views, collection.slug).toHaveProperty(
        "list.Component",
        expect.stringMatching(/(?:Native|Forms)ListView$/),
      );
      expect(views, collection.slug).toHaveProperty(
        "edit.default.Component",
        expect.stringMatching(/(?:Native|Forms)Edit/),
      );
    }
  }, 60_000);

  it("draws one frame around each collection's screens", async () => {
    const { isWebStudioNativeTemplateRoute } =
      await import("../../../apps/admin/src/cms-ui/web-studio/shell/native-routes");

    for (const slug of ["pages", "forms", "navigation", "media"]) {
      expect(
        isWebStudioNativeTemplateRoute(`/web-studio/collections/${slug}`),
        slug,
      ).toBe(true);
    }
  });
});
