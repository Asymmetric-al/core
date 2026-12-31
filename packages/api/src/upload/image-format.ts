import { MAX_FUNCTION_IMAGE_BYTES } from "@asym/lib/image-utils";

import { readCappedBody } from "../shared/capped-body";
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

export async function readForm(request: Request): Promise<FormData> {
  const body = await readCappedBody(request, {
    maxBytes: MAX_UPLOAD_BODY_BYTES,
    tooLarge: IMAGE_TOO_LARGE,
    unreadable: "Invalid form data.",
  });

  try {
    return await new Response(body, {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch {
    throw new ApiHttpError(400, "Invalid form data.");
  }
}
