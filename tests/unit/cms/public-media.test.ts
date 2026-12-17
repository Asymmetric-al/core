import {
  resolvePublicCmsMediaUrl,
  resolveRenderablePublicCmsImage,
} from "@asym/lib/cms/public-media";
import { describe, expect, it } from "vitest";

const CMS_BASE_URL = "http://127.0.0.1:3030";

const PUBLIC_MEDIA = {
  id: "44",
  alt: "Jane in field",
  url: "/web-studio/api/media/file/jane.jpg",
  thumbnailURL: "/web-studio/api/media/file/jane-320.jpg",
  cardURL: "/web-studio/api/media/file/jane-960.jpg",
  width: 1200,
  height: 800,
  mimeType: "image/jpeg",
  filename: "jane.jpg",
  caption: "Jane serving in June",
};

describe("resolvePublicCmsMediaUrl", () => {
  it("joins admin-relative media paths to the CMS base origin", () => {
    expect(
      resolvePublicCmsMediaUrl(
        "/web-studio/api/media/file/jane.jpg",
        CMS_BASE_URL,
      ),
    ).toBe("http://127.0.0.1:3030/web-studio/api/media/file/jane.jpg");
  });

  it("passes absolute URLs through only on the CMS media origin", () => {
    expect(
      resolvePublicCmsMediaUrl(
        "http://127.0.0.1:3030/web-studio/api/media/file/x.jpg",
        CMS_BASE_URL,
      ),
    ).toBe("http://127.0.0.1:3030/web-studio/api/media/file/x.jpg");
  });

  it("rejects the old media route and admits only the route under /web-studio/api", () => {
    // Payload's media route moved under /web-studio/api (AL-2675). The old
    // route was admitted for the release that moved it, beside an admin that
    // still served it (plan 7.4, council r2 CR3); now a link that holds the
    // old route resolves to nothing, so no image is drawn from it.
    expect(
      resolvePublicCmsMediaUrl("/api/media/file/jane.jpg", CMS_BASE_URL),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl(
        "http://127.0.0.1:3030/api/media/file/jane.jpg",
        CMS_BASE_URL,
      ),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl(
        "/web-studio/api/media/file/jane.jpg",
        CMS_BASE_URL,
      ),
    ).toBe("http://127.0.0.1:3030/web-studio/api/media/file/jane.jpg");
    // Nothing else under /api or /web-studio/api is an image.
    expect(resolvePublicCmsMediaUrl("/api/pages", CMS_BASE_URL)).toBeNull();
    expect(
      resolvePublicCmsMediaUrl("/web-studio/api/pages", CMS_BASE_URL),
    ).toBeNull();
  });

  it("rejects CMS-origin URLs outside the media file route", () => {
    expect(resolvePublicCmsMediaUrl("/admin", CMS_BASE_URL)).toBeNull();
    expect(
      resolvePublicCmsMediaUrl(
        "http://127.0.0.1:3030/robots.txt",
        CMS_BASE_URL,
      ),
    ).toBeNull();
  });

  it("rejects absolute URLs on foreign hosts (they would break at next/image's host allowlist)", () => {
    expect(
      resolvePublicCmsMediaUrl("https://cdn.example.org/x.jpg", CMS_BASE_URL),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl("http://127.0.0.1:9999/x.jpg", CMS_BASE_URL),
    ).toBeNull();
  });

  it("admits absolute Vercel Blob public-store URLs (hosted Payload media origin)", () => {
    const blobUrl =
      "https://store123.public.blob.vercel-storage.com/web-studio/media/jane.jpg";

    expect(resolvePublicCmsMediaUrl(blobUrl, CMS_BASE_URL)).toBe(blobUrl);
    // Blob URLs do not need a CMS base — production media is absolute.
    expect(resolvePublicCmsMediaUrl(blobUrl, null)).toBe(blobUrl);
  });

  it("rejects lookalike hosts that are not a Vercel Blob public store", () => {
    expect(
      resolvePublicCmsMediaUrl(
        "https://evil.public.blob.vercel-storage.com.attacker.example/x.jpg",
        CMS_BASE_URL,
      ),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl(
        "https://store123.private.blob.vercel-storage.com/x.jpg",
        CMS_BASE_URL,
      ),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl(
        "http://store123.public.blob.vercel-storage.com/x.jpg",
        CMS_BASE_URL,
      ),
    ).toBeNull();
  });

  it("rejects unsafe or unresolvable URLs fail-safe", () => {
    expect(resolvePublicCmsMediaUrl(null, CMS_BASE_URL)).toBeNull();
    expect(resolvePublicCmsMediaUrl("", CMS_BASE_URL)).toBeNull();
    expect(resolvePublicCmsMediaUrl("   ", CMS_BASE_URL)).toBeNull();
    expect(
      resolvePublicCmsMediaUrl("//evil.example.org/x.jpg", CMS_BASE_URL),
    ).toBeNull();
    expect(
      // oxlint-disable-next-line no-script-url -- AL-2728: The media resolver must reject the literal script URL even with a CMS origin.
      resolvePublicCmsMediaUrl("javascript:alert(1)", CMS_BASE_URL),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl("data:image/png;base64,x", CMS_BASE_URL),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl("relative/no-slash.jpg", CMS_BASE_URL),
    ).toBeNull();
    // `new URL("/\\evil...", base)` would otherwise escape to evil.example.org.
    expect(
      resolvePublicCmsMediaUrl("/\\evil.example.org/x.jpg", CMS_BASE_URL),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl("/\\\\evil.example.org/x.jpg", CMS_BASE_URL),
    ).toBeNull();
  });

  it("resolves nothing when the CMS base URL is missing or not http(s)", () => {
    expect(
      resolvePublicCmsMediaUrl("/web-studio/api/media/file/x.jpg", null),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl("/web-studio/api/media/file/x.jpg", ""),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl(
        "/web-studio/api/media/file/x.jpg",
        "ftp://cms.example",
      ),
    ).toBeNull();
    expect(
      resolvePublicCmsMediaUrl("/web-studio/api/media/file/x.jpg", "not a url"),
    ).toBeNull();
  });
});

describe("resolveRenderablePublicCmsImage", () => {
  it("resolves a fully serialized public media object", () => {
    expect(resolveRenderablePublicCmsImage(PUBLIC_MEDIA, CMS_BASE_URL)).toEqual(
      {
        src: "http://127.0.0.1:3030/web-studio/api/media/file/jane.jpg",
        alt: "Jane in field",
        width: 1200,
        height: 800,
        caption: "Jane serving in June",
      },
    );
  });

  it("treats a bare reference id as not renderable (unpopulated or non-public-eligible)", () => {
    expect(resolveRenderablePublicCmsImage("44", CMS_BASE_URL)).toBeNull();
    expect(resolveRenderablePublicCmsImage(44, CMS_BASE_URL)).toBeNull();
    expect(resolveRenderablePublicCmsImage(null, CMS_BASE_URL)).toBeNull();
    expect(resolveRenderablePublicCmsImage(undefined, CMS_BASE_URL)).toBeNull();
  });

  it("fails safe on missing URL or missing intrinsic dimensions", () => {
    expect(
      resolveRenderablePublicCmsImage(
        { ...PUBLIC_MEDIA, url: null },
        CMS_BASE_URL,
      ),
    ).toBeNull();
    expect(
      resolveRenderablePublicCmsImage(
        { ...PUBLIC_MEDIA, width: null },
        CMS_BASE_URL,
      ),
    ).toBeNull();
    expect(
      resolveRenderablePublicCmsImage(
        { ...PUBLIC_MEDIA, height: 0 },
        CMS_BASE_URL,
      ),
    ).toBeNull();
    expect(
      resolveRenderablePublicCmsImage(
        { ...PUBLIC_MEDIA, width: Number.NaN },
        CMS_BASE_URL,
      ),
    ).toBeNull();
  });

  it("renders missing alt text as decorative and blank captions as absent", () => {
    const resolved = resolveRenderablePublicCmsImage(
      { ...PUBLIC_MEDIA, alt: null, caption: "   " },
      CMS_BASE_URL,
    );

    expect(resolved?.alt).toBe("");
    expect(resolved?.caption).toBeNull();
  });

  it("rounds fractional dimensions for next/image", () => {
    const resolved = resolveRenderablePublicCmsImage(
      { ...PUBLIC_MEDIA, width: 1199.6, height: 799.4 },
      CMS_BASE_URL,
    );

    expect(resolved?.width).toBe(1200);
    expect(resolved?.height).toBe(799);
  });

  it("fails safe when rounding would yield a non-positive dimension", () => {
    expect(
      resolveRenderablePublicCmsImage(
        { ...PUBLIC_MEDIA, width: 0.3, height: 800 },
        CMS_BASE_URL,
      ),
    ).toBeNull();
    expect(
      resolveRenderablePublicCmsImage(
        { ...PUBLIC_MEDIA, width: 1200, height: 0.4 },
        CMS_BASE_URL,
      ),
    ).toBeNull();
  });

  it("resolves Blob-backed absolute media URLs into a renderable image", () => {
    const blobUrl =
      "https://store123.public.blob.vercel-storage.com/web-studio/media/jane.jpg";

    expect(
      resolveRenderablePublicCmsImage(
        { ...PUBLIC_MEDIA, url: blobUrl },
        CMS_BASE_URL,
      ),
    ).toEqual({
      src: blobUrl,
      alt: "Jane in field",
      width: 1200,
      height: 800,
      caption: "Jane serving in June",
    });
  });
});
