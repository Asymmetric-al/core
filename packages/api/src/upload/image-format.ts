import { MAX_FUNCTION_IMAGE_BYTES } from "@asym/lib/image-utils";

import { ApiHttpError } from "../shared/http-errors";

export const MAX_PROFILE_IMAGE_BYTES = MAX_FUNCTION_IMAGE_BYTES;
export const MULTIPART_OVERHEAD_ALLOWANCE_BYTES = 64 * 1024;

export const MAX_UPLOAD_BODY_BYTES =
  MAX_PROFILE_IMAGE_BYTES + MULTIPART_OVERHEAD_ALLOWANCE_BYTES;

export const IMAGE_TOO_LARGE = "Image file must be 4 MB or smaller.";

const EXTENSION_BY_TYPE = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;

export type ProfileImageType = keyof typeof EXTENSION_BY_TYPE;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ascii = (text: string) => [...Buffer.from(text, "ascii")];

function startsWith(bytes: Uint8Array, expected: number[], offset = 0) {
  return (
    bytes.length >= offset + expected.length &&
    expected.every((byte, index) => bytes[offset + index] === byte)
  );
}

export function isProfileImageType(type: string): type is ProfileImageType {
  return Object.hasOwn(EXTENSION_BY_TYPE, type);
}

export function extensionForImageType(type: ProfileImageType): string {
  return EXTENSION_BY_TYPE[type];
}

export function matchesImageSignature(
  bytes: Uint8Array,
  type: ProfileImageType,
): boolean {
  switch (type) {
    case "image/jpeg": {
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    }

    case "image/png": {
      return startsWith(bytes, PNG_SIGNATURE);
    }

    case "image/gif": {
      return (
        startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))
      );
    }

    case "image/webp": {
      return (
        startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)
      );
    }

    default: {
      return false;
    }
  }
}

function assertDeclaredLengthWithinCap(request: Request) {
  const declared = request.headers.get("content-length")?.trim();

  if (
    declared &&
    /^\d+$/.test(declared) &&
    Number(declared) > MAX_UPLOAD_BODY_BYTES
  ) {
    throw new ApiHttpError(413, IMAGE_TOO_LARGE);
  }
}

async function readCappedBody(
  request: Request,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      total += value.byteLength;

      if (total > MAX_UPLOAD_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new ApiHttpError(413, IMAGE_TOO_LARGE);
      }

      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ApiHttpError) {
      throw error;
    }

    throw new ApiHttpError(400, "Invalid form data.");
  } finally {
    reader.releaseLock();
  }

  const joined = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return joined;
}

export async function readForm(request: Request): Promise<FormData> {
  assertDeclaredLengthWithinCap(request);
  const body = await readCappedBody(request);

  try {
    return await new Response(body, {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch {
    throw new ApiHttpError(400, "Invalid form data.");
  }
}
