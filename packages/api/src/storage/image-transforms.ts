import { createHash } from "node:crypto";

import sharp from "sharp";
import type { Metadata, Sharp } from "sharp";

import { validateStrictImageContainer } from "./image-container";
import {
  MEDIA_MAX_BYTES,
  MEDIA_MAX_PIXELS,
  MEDIA_MAX_VARIANT_BYTES,
} from "./media-constants";
import type { MediaMimeType } from "./media-constants";
import { ApiHttpError } from "../shared/api-http-error";

sharp.cache(false);

async function encodeImageFormat(
  pipeline: Sharp,
  mimeType: MediaMimeType,
  quality: number,
): Promise<Buffer> {
  if (mimeType === "image/jpeg") {
    return await pipeline.jpeg({ quality, mozjpeg: false }).toBuffer();
  }

  if (mimeType === "image/webp") {
    return await pipeline.webp({ quality }).toBuffer();
  }

  return await pipeline.png({ compressionLevel: 9 }).toBuffer();
}

export function createImageTransforms(
  formatToMime: ReadonlyMap<string, MediaMimeType>,
  deadline?: number,
) {
  function openImage(bytes: Buffer) {
    const image = sharp(bytes, {
      limitInputPixels: MEDIA_MAX_PIXELS,
      failOn: "error",
    });

    if (deadline === undefined) {
      return image;
    }

    const seconds = Math.ceil((deadline - performance.now()) / 1000);

    if (seconds <= 0) {
      throw new ApiHttpError(503, "Picture preparation timed out");
    }

    return image.timeout({ seconds });
  }

  function rethrowTimeout(message: string) {
    if (
      deadline !== undefined &&
      (performance.now() >= deadline || /timeout/i.test(message))
    ) {
      throw new ApiHttpError(503, "Picture preparation timed out");
    }
  }

  async function assertZeroMetadata(bytes: Buffer): Promise<{
    width: number;
    height: number;
    mimeType: MediaMimeType;
  }> {
    const meta = await openImage(bytes).metadata();

    const mimeType = meta.format ? formatToMime.get(meta.format) : undefined;

    if (
      !mimeType ||
      meta.width === undefined ||
      meta.height === undefined ||
      meta.width <= 0 ||
      meta.height <= 0 ||
      meta.exif !== undefined ||
      meta.icc !== undefined ||
      meta.iptc !== undefined ||
      meta.xmp !== undefined ||
      meta.orientation !== undefined
    ) {
      throw new ApiHttpError(
        500,
        "Stored media failed metadata sanitization verification",
      );
    }

    return {
      width: meta.width,
      height: meta.height,
      mimeType,
    };
  }

  async function sanitizeMasterImage(rawBytes: Buffer): Promise<{
    bytes: Buffer;
    width: number;
    height: number;
    mimeType: MediaMimeType;
    contentHash: string;
  }> {
    if (rawBytes.byteLength === 0) {
      throw new ApiHttpError(400, "Uploaded media object is empty");
    }

    if (rawBytes.byteLength > MEDIA_MAX_BYTES) {
      throw new ApiHttpError(413, "Uploaded media exceeds maximum byte limit");
    }

    const container = validateStrictImageContainer(rawBytes);

    let probe: Metadata;

    try {
      probe = await openImage(rawBytes).metadata();
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      rethrowTimeout(message);

      if (/pixel limit/i.test(message)) {
        throw new ApiHttpError(422, "Image exceeds 25 megapixel limit");
      }

      throw new ApiHttpError(415, "Unsupported or corrupted image file");
    }

    const mimeType = probe.format ? formatToMime.get(probe.format) : undefined;

    if (!mimeType || mimeType !== container.mimeType) {
      throw new ApiHttpError(
        415,
        "Unsupported image format; only JPEG, PNG, and WebP are allowed",
      );
    }

    if (
      probe.width === undefined ||
      probe.height === undefined ||
      probe.width <= 0 ||
      probe.height <= 0
    ) {
      throw new ApiHttpError(415, "Invalid image dimensions");
    }

    if (probe.width * probe.height > MEDIA_MAX_PIXELS) {
      throw new ApiHttpError(422, "Image exceeds 25 megapixel limit");
    }

    let masterBytes: Buffer;

    try {
      masterBytes = await encodeImageFormat(
        openImage(rawBytes).rotate(),
        mimeType,
        88,
      );
    } catch (error) {
      rethrowTimeout(error instanceof Error ? error.message : "");
      throw new ApiHttpError(415, "Image could not be decoded safely");
    }

    if (masterBytes.byteLength > MEDIA_MAX_BYTES && mimeType !== "image/png") {
      for (const quality of [75, 60]) {
        masterBytes = await encodeImageFormat(
          openImage(rawBytes).rotate(),
          mimeType,
          quality,
        );

        if (masterBytes.byteLength <= MEDIA_MAX_BYTES) {
          break;
        }
      }
    }

    if (masterBytes.byteLength > MEDIA_MAX_BYTES) {
      throw new ApiHttpError(
        413,
        "Sanitized master exceeds maximum byte limit",
        undefined,
        "output_size",
      );
    }

    const verified = await assertZeroMetadata(masterBytes);
    const contentHash = createHash("sha256").update(masterBytes).digest("hex");

    return { bytes: masterBytes, ...verified, contentHash };
  }

  async function encodeBoundedVariant(
    masterBytes: Buffer,
    sourceMimeType: MediaMimeType,
    targetWidth: number,
  ): Promise<{
    bytes: Buffer;
    width: number;
    height: number;
    mimeType: MediaMimeType;
  }> {
    const resized = () =>
      openImage(masterBytes).resize({
        width: targetWidth,
        withoutEnlargement: true,
      });

    let bytes = await encodeImageFormat(resized(), sourceMimeType, 85);

    if (bytes.byteLength > MEDIA_MAX_VARIANT_BYTES) {
      if (sourceMimeType === "image/png") {
        bytes = await resized()
          .png({ palette: true, quality: 85, compressionLevel: 9 })
          .toBuffer();

        if (bytes.byteLength > MEDIA_MAX_VARIANT_BYTES) {
          bytes = await resized().webp({ quality: 82 }).toBuffer();
        }
      } else {
        for (const quality of [72, 58]) {
          bytes = await encodeImageFormat(resized(), sourceMimeType, quality);

          if (bytes.byteLength <= MEDIA_MAX_VARIANT_BYTES) {
            break;
          }
        }
      }
    }

    if (bytes.byteLength > MEDIA_MAX_VARIANT_BYTES) {
      throw new ApiHttpError(
        413,
        "Bounded variant exceeds maximum byte limit",
        undefined,
        "output_size",
      );
    }

    const verified = await assertZeroMetadata(bytes);

    return { bytes, ...verified };
  }

  return { assertZeroMetadata, sanitizeMasterImage, encodeBoundedVariant };
}
