import { describe, expect, it } from "vitest";

import { serializePublishedPageLike } from "../../../apps/admin/src/cms/preview/serialize-published-page";

const media = {
  id: 44,
  alt: "Jane in field",
  url: "/web-studio/api/media/file/jane.jpg",
  width: 1200,
  height: 800,
  mimeType: "image/jpeg",
  filename: "jane.jpg",
  caption: "Jane serving in June",
  tenant: 99,
  prefix: "private-storage-prefix",
  _objectKey: "private-main-object-key",
  original: {
    filename: "jane-original.jpg",
    _objectKey: "private-original-object-key",
  },
};

function pageWithMedia(value: unknown) {
  return {
    id: 12,
    title: "From the field",
    slug: "from-the-field",
    layout: [{ blockType: "media-feature", media: value }],
  };
}

describe("admin preview media (D-18: WP6 part 2b makes media a plain record of alt, credit and folder, so the preview no longer reads file fields or variants)", () => {
  it("keeps the media id and alt text and leaves every file field empty, whatever the stored document carries", () => {
    const doc = pageWithMedia({
      ...media,
      variants: {
        thumbnail: { url: "/web-studio/api/media/file/jane-320.jpg" },
        card: { url: "/web-studio/api/media/file/jane-960.jpg" },
      },
    });

    expect(serializePublishedPageLike(doc).layout).toEqual([
      {
        id: null,
        blockName: null,
        blockType: "media-feature",
        title: null,
        body: null,
        media: {
          id: "44",
          alt: "Jane in field",
          url: null,
          thumbnailURL: null,
          cardURL: null,
          width: null,
          height: null,
          mimeType: null,
        },
        mediaCaption: null,
      },
    ]);
  });
});
