import { describe, expect, it } from "vitest";

import { resolveRenderablePublicCmsImage } from "@asym/lib/cms/public-media";
import type { PublicCmsMediaInput } from "@asym/lib/cms/public-media";
import { renderPublicCmsPageContent } from "@asym/lib/cms/public-page-renderer";
import { readReleaseImage } from "@asym/lib/cms/release-image";

const CMS_BASE = "https://cms.example.org";
const VALID_ASSET_ID = "123e4567-e89b-42d3-a456-426614174000";

describe("packages/lib Wave 3 CMS media and release image preservation", () => {
  it("resolves valid PublicCmsMediaInput records and fails safe on non-media shapes", () => {
    const validMedia: PublicCmsMediaInput = {
      url: "/web-studio/api/media/file/mission.webp",
      alt: "Team gathering",
      width: 1200,
      height: 800,
      caption: "Summer gathering",
    };

    expect(resolveRenderablePublicCmsImage(validMedia, CMS_BASE)).toEqual({
      src: "https://cms.example.org/web-studio/api/media/file/mission.webp",
      alt: "Team gathering",
      width: 1200,
      height: 800,
      caption: "Summer gathering",
    });

    const invalidCases: PublicCmsMediaInput[] = [
      null,
      undefined,
      false,
      true,
      42,
      "bare-id",
      [validMedia],
      { url: "https://evil.example.net/x.jpg", width: 800, height: 600 },
      {
        url: "/web-studio/api/media/file/missing-dims.webp",
        width: 0,
        height: 600,
      },
      { url: 123, width: 800, height: 600 },
    ];

    for (const candidate of invalidCases) {
      expect(resolveRenderablePublicCmsImage(candidate, CMS_BASE)).toBeNull();
    }
  });

  it("normalizes missing alt and blank caption on valid media", () => {
    const resolved = resolveRenderablePublicCmsImage(
      {
        url: "https://storeabc.public.blob.vercel-storage.com/photo.jpg",
        alt: null,
        width: 640.4,
        height: 480.6,
        caption: "   ",
      },
      null,
    );

    expect(resolved).toEqual({
      src: "https://storeabc.public.blob.vercel-storage.com/photo.jpg",
      alt: "",
      width: 640,
      height: 481,
      caption: null,
    });
  });

  it("validates release image asset ids and normalizes alt text", () => {
    expect(readReleaseImage(VALID_ASSET_ID, "Field photo")).toEqual({
      assetId: VALID_ASSET_ID,
      alt: "Field photo",
    });

    expect(readReleaseImage(VALID_ASSET_ID, 42)).toEqual({
      assetId: VALID_ASSET_ID,
      alt: "",
    });

    expect(readReleaseImage(VALID_ASSET_ID, null)).toEqual({
      assetId: VALID_ASSET_ID,
      alt: "",
    });

    expect(readReleaseImage(null, "Field photo")).toBeNull();
    expect(readReleaseImage(undefined, "Field photo")).toBeNull();
    expect(readReleaseImage("not-a-uuid", "Field photo")).toBeNull();
    expect(
      readReleaseImage(VALID_ASSET_ID.toUpperCase(), "Field photo"),
    ).toBeNull();
  });

  it("renders valid lexical upload media nodes and ignores non-string mediaId values", () => {
    const validNodes = renderPublicCmsPageContent(
      {
        root: {
          children: [
            {
              type: "upload",
              relationTo: "media",
              mediaId: VALID_ASSET_ID,
              alt: "Valid upload",
            },
          ],
        },
      },
      "page-valid",
    );

    expect(validNodes).not.toBeNull();

    const invalidNodes = renderPublicCmsPageContent(
      {
        root: {
          children: [
            {
              type: "upload",
              relationTo: "media",
              mediaId: 12_345,
              alt: "Numeric id",
            },
          ],
        },
      },
      "page-invalid",
    );

    expect(invalidNodes).toBeNull();
  });
});
