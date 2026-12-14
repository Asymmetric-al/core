import { afterEach, describe, expect, it, vi } from "vitest";

import { uploadUpdateImage } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/update-image-upload";

const ASSET = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";
const SIGNED = "http://127.0.0.1:54321/storage/v1/upload/sign/cms-media/tmp";

function png() {
  return new File([new Uint8Array([0x89, 0x50])], "photo.png", {
    type: "image/png",
  });
}

function routeUploads(routes: {
  start: () => Response;
  stored?: () => Response;
  finalize?: () => Response;
}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);

    if (url.endsWith("/api/updates/media/start")) {
      return routes.start();
    }

    if (url === SIGNED) {
      return (routes.stored ?? (() => new Response(null, { status: 200 })))();
    }

    if (url.endsWith("/api/updates/media/finalize")) {
      return (routes.finalize ?? (() => Response.json({ assetId: ASSET })))();
    }

    throw new Error(`unexpected ${url}`);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("uploadUpdateImage", () => {
  it("refuses an image type the feed does not accept before any request", async () => {
    const fetch = routeUploads({ start: () => Response.json({}) });

    await expect(
      uploadUpdateImage(new File(["x"], "anim.gif", { type: "image/gif" })),
    ).rejects.toThrow("Choose a JPEG, PNG or WebP image.");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("surfaces the server's refusal text when the start is refused", async () => {
    routeUploads({
      start: () =>
        Response.json({ error: "Updates are paused." }, { status: 403 }),
    });

    await expect(uploadUpdateImage(png())).rejects.toThrow(
      "Updates are paused.",
    );
  });

  it("falls back to its own message when the refusal has no usable text", async () => {
    routeUploads({
      start: () => Response.json({ error: "" }, { status: 403 }),
    });

    await expect(uploadUpdateImage(png())).rejects.toThrow(
      "The upload could not start.",
    );

    routeUploads({
      start: () => new Response("not json", { status: 500 }),
    });

    await expect(uploadUpdateImage(png())).rejects.toThrow(
      "The upload could not start.",
    );
  });

  it("refuses a start answer without a text asset id or signed address", async () => {
    routeUploads({
      start: () => Response.json({ assetId: 42, signedUrl: SIGNED }),
    });

    await expect(uploadUpdateImage(png())).rejects.toThrow(
      "The upload could not start. Try again.",
    );

    routeUploads({ start: () => Response.json({ assetId: ASSET }) });

    await expect(uploadUpdateImage(png())).rejects.toThrow(
      "The upload could not start. Try again.",
    );
  });

  it("refuses a signed address that is not http or https", async () => {
    const fetch = routeUploads({
      start: () =>
        Response.json({
          assetId: ASSET,
          signedUrl: "ftp://example.org/upload",
        }),
    });

    await expect(uploadUpdateImage(png())).rejects.toThrow(
      "The upload could not start. Try again.",
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("surfaces the finalize refusal and returns the custody address on success", async () => {
    routeUploads({
      start: () => Response.json({ assetId: ASSET, signedUrl: SIGNED }),
      finalize: () =>
        Response.json(
          { error: "The image failed its check." },
          { status: 422 },
        ),
    });

    await expect(uploadUpdateImage(png())).rejects.toThrow(
      "The image failed its check.",
    );

    routeUploads({
      start: () => Response.json({ assetId: ASSET, signedUrl: SIGNED }),
    });

    await expect(uploadUpdateImage(png())).resolves.toBe(`/api/media/${ASSET}`);
  });
});
