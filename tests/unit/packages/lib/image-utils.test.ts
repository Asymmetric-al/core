import { CanvasRenderingContext2D, createCanvas, loadImage } from "canvas";
import { JSDOM } from "jsdom";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getCroppedImg,
  validateImageFile,
} from "../../../../packages/lib/image-utils";

const MiB = 1024 * 1024;

/** A File double reporting `size` without allocating that many bytes. */
function fileOfSize(name: string, type: string, size: number) {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });

  return file;
}

describe("validateImageFile", () => {
  it("accepts a PNG just over 2 MiB (no client-side 2 MB limit)", () => {
    expect(
      validateImageFile(fileOfSize("photo.png", "image/png", 2 * MiB + 1)),
    ).toEqual({ valid: true });
  });

  it("accepts a 10 MiB JPEG", () => {
    expect(
      validateImageFile(fileOfSize("photo.jpg", "image/jpeg", 10 * MiB)),
    ).toEqual({ valid: true });
  });

  it("accepts a file of exactly 50 MiB", () => {
    expect(
      validateImageFile(fileOfSize("photo.jpg", "image/jpeg", 50 * MiB)),
    ).toEqual({ valid: true });
  });

  it("rejects a file of 50 MiB + 1 byte as file_too_large", () => {
    expect(
      validateImageFile(fileOfSize("photo.jpg", "image/jpeg", 50 * MiB + 1)),
    ).toEqual({
      valid: false,
      error: "file_too_large",
      message: "File is extremely large (>50MB). Please use a smaller image.",
    });
  });

  it("rejects a .txt text/plain file as invalid_type", () => {
    expect(
      validateImageFile(fileOfSize("notes.txt", "text/plain", 20)),
    ).toEqual({
      valid: false,
      error: "invalid_type",
      message:
        "Unsupported file type. Please use .jpg, .jpeg, .png, .webp, .gif",
    });
  });

  it("accepts an allowed extension when the MIME type is empty (MIME or extension)", () => {
    expect(validateImageFile(fileOfSize("photo.png", "", 1024))).toEqual({
      valid: true,
    });
  });

  it("accepts an allowed MIME type when the extension is not allowed (MIME or extension)", () => {
    expect(
      validateImageFile(fileOfSize("photo.upload", "image/webp", 1024)),
    ).toEqual({ valid: true });
  });
});

describe("getCroppedImg", () => {
  const red = [255, 0, 0, 255];
  const clear = [0, 0, 0, 0];
  const blue = [0, 0, 255, 128];

  function markedPreview(width = 8) {
    const source = createCanvas(width, 5);
    const ctx = source.getContext("2d");
    ctx.fillStyle = "red";
    ctx.fillRect(5, 1, 1, 1);
    ctx.fillStyle = "#0000ff80";
    ctx.fillRect(7, 1, 1, 1);

    return source.toDataURL();
  }

  function observeReadback() {
    return vi.spyOn(CanvasRenderingContext2D.prototype, "getImageData");
  }

  async function readPixels(blob: Blob | null) {
    assert.isNotNull(blob);
    const image = await loadImage(Buffer.from(await blob.arrayBuffer()));
    const { width, height } = image;
    const output = createCanvas(width, height).getContext("2d");
    output.drawImage(image, 0, 0);

    return [...output.getImageData(0, 0, width, height).data];
  }

  beforeEach(() => {
    const { window } = new JSDOM("", { resources: "usable" });
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("HTMLCanvasElement", window.HTMLCanvasElement);
    vi.stubGlobal("Image", window.Image);

    return () => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      window.close();
    };
  });

  it("draws only the selected pixels without a preview-sized canvas or readback", async () => {
    const widths = vi.spyOn(HTMLCanvasElement.prototype, "width", "set");
    const heights = vi.spyOn(HTMLCanvasElement.prototype, "height", "set");

    const readback = observeReadback();

    const blob = await getCroppedImg(
      markedPreview(),
      { x: 5, y: 1, width: 3, height: 1 },
      0,
      undefined,
      { outputFormat: "image/jpeg", preserveTransparency: true },
    );

    expect(blob?.type).toBe("image/png");
    expect(Math.max(...widths.mock.calls.flat())).toBe(3);
    expect(Math.max(...heights.mock.calls.flat())).toBe(1);
    expect(readback).not.toHaveBeenCalled();
    await expect(readPixels(blob)).resolves.toEqual([
      ...red,
      ...clear,
      ...blue,
    ]);
  });

  it.each([
    { name: "a quarter turn", x: 3, y: 5, rotation: 90 },
    {
      name: "a horizontal flip",
      x: 2,
      y: 1,
      flip: { horizontal: true, vertical: false },
    },
    {
      name: "a vertical flip",
      x: 5,
      y: 3,
      flip: { horizontal: false, vertical: true },
    },
    { name: "a fractional origin", x: 5.75, y: 1.75 },
    { name: "an out-of-bounds origin", x: -1, y: 1, expected: clear },
    { name: "an image beyond the preview limit", x: 5, y: 1, width: 4097 },
  ])(
    "keeps the original pixel readback for $name",
    async ({ x, y, rotation, flip, width, expected }) => {
      const readback = observeReadback();

      const blob = await getCroppedImg(
        markedPreview(width),
        { x, y, width: 1, height: 1 },
        rotation,
        flip,
        { outputFormat: "image/png" },
      );

      expect(readback).toHaveBeenCalledWith(x, y, 1, 1);
      await expect(readPixels(blob)).resolves.toEqual(expected ?? red);
    },
  );
});
