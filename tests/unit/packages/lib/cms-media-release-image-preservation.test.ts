import { describe, expect, it } from "vitest";

import { renderPublicCmsPageContent } from "@asym/lib/cms/public-page-renderer";
import { readReleaseImage } from "@asym/lib/cms/release-image";

const VALID_ASSET_ID = "123e4567-e89b-42d3-a456-426614174000";

describe("packages/lib Wave 3 CMS media and release image preservation", () => {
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
