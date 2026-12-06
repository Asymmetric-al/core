import {
  getAuthContext,
  requireTenantAdministrator,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import { serverEnv } from "@asym/env";
import { generateCloudinarySignature } from "@asym/lib/cloudinary-server";
import { type NextRequest, NextResponse } from "next/server";
import sharp, { type Metadata } from "sharp";

import {
  ApiHttpError,
  ApiResponseContractError,
  toErrorResponse,
} from "../shared/http-errors";
import {
  extensionForImageType,
  IMAGE_TOO_LARGE,
  isProfileImageType,
  matchesImageSignature,
  MAX_PROFILE_IMAGE_BYTES,
  readForm,
  type ProfileImageType,
} from "../upload/image";

sharp.cache(false);

const ALLOWED_IMAGE_TYPES: readonly ProfileImageType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];
const FORMAT_TO_IMAGE_TYPE: Record<string, ProfileImageType> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};
const EMAIL_ASSET_MAX_PIXELS = 25_000_000;
const TEMPLATE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const SUPABASE_EMAIL_ASSETS_BUCKET = "email-assets";

async function requireAdminContext(
  request?: Request,
): Promise<AuthenticatedContext> {
  const auth = await getAuthContext(request);
  requireTenantAdministrator(auth);
  return auth as AuthenticatedContext;
}

type VerifiedImageFile = {
  file: File;
  contentType: ProfileImageType;
  extension: string;
};

function detectImageType(bytes: Uint8Array): ProfileImageType | null {
  for (const candidate of ALLOWED_IMAGE_TYPES) {
    if (matchesImageSignature(bytes, candidate)) {
      return candidate;
    }
  }
  return null;
}

function explicitExtensionOf(filename: string): string | null {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot === filename.length - 1) return null;
  const raw = filename.slice(dot + 1).toLowerCase();
  return raw === "jpeg" ? "jpg" : raw;
}

function parseTemplateId(value: FormDataEntryValue | null): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new ApiHttpError(400, "Invalid template identifier.");
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!TEMPLATE_ID_PATTERN.test(trimmed)) {
    throw new ApiHttpError(400, "Invalid template identifier.");
  }
  return trimmed;
}

async function reencodeImage(
  rawBytes: Buffer,
  detectedType: ProfileImageType,
): Promise<Buffer> {
  const animated = detectedType === "image/gif";
  const sharpOptions = {
    limitInputPixels: EMAIL_ASSET_MAX_PIXELS,
    failOn: "error" as const,
    animated,
  };

  let probe: Metadata;
  try {
    probe = await sharp(rawBytes, sharpOptions).metadata();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/pixel limit/i.test(message)) {
      throw new ApiHttpError(422, "Image exceeds pixel limit.");
    }
    throw new ApiHttpError(415, "Unsupported or corrupted image file.");
  }

  const decodedType = probe.format
    ? FORMAT_TO_IMAGE_TYPE[probe.format]
    : undefined;
  if (!decodedType || decodedType !== detectedType) {
    throw new ApiHttpError(415, "Image content does not match its type.");
  }
  if (
    typeof probe.width !== "number" ||
    typeof probe.height !== "number" ||
    probe.width <= 0 ||
    probe.height <= 0
  ) {
    throw new ApiHttpError(415, "Invalid image dimensions.");
  }
  if (probe.width * probe.height > EMAIL_ASSET_MAX_PIXELS) {
    throw new ApiHttpError(422, "Image exceeds pixel limit.");
  }

  try {
    const pipeline = sharp(rawBytes, sharpOptions);
    switch (detectedType) {
      case "image/png":
        return await pipeline.rotate().png().toBuffer();
      case "image/jpeg":
        return await pipeline.rotate().jpeg({ quality: 88 }).toBuffer();
      case "image/webp":
        return await pipeline.rotate().webp({ quality: 88 }).toBuffer();
      case "image/gif":
        return await pipeline.gif().toBuffer();
    }
  } catch {
    throw new ApiHttpError(415, "Image could not be decoded safely.");
  }
}

async function validateImageFile(
  value: FormDataEntryValue | null,
): Promise<VerifiedImageFile> {
  if (!(value instanceof File)) {
    throw new ApiHttpError(400, "Image file is required.");
  }
  if (!isProfileImageType(value.type)) {
    throw new ApiHttpError(415, "Unsupported image type.");
  }
  if (value.size > MAX_PROFILE_IMAGE_BYTES) {
    throw new ApiHttpError(413, IMAGE_TOO_LARGE);
  }
  const rawBytes = Buffer.from(await value.arrayBuffer());
  const detectedType = detectImageType(rawBytes.subarray(0, 12));
  if (!detectedType || detectedType !== value.type) {
    throw new ApiHttpError(415, "Image content does not match its type.");
  }
  const extension = extensionForImageType(detectedType);
  const explicitExtension = explicitExtensionOf(value.name);
  if (explicitExtension !== null && explicitExtension !== extension) {
    throw new ApiHttpError(
      415,
      "Image filename extension does not match its content.",
    );
  }
  const reencoded = await reencodeImage(rawBytes, detectedType);
  if (reencoded.byteLength === 0) {
    throw new ApiHttpError(415, "Image could not be decoded safely.");
  }
  if (reencoded.byteLength > MAX_PROFILE_IMAGE_BYTES) {
    throw new ApiHttpError(413, IMAGE_TOO_LARGE);
  }
  const sanitizedFile = new File(
    [new Uint8Array(reencoded)],
    `asset.${extension}`,
    { type: detectedType },
  );
  return {
    file: sanitizedFile,
    contentType: detectedType,
    extension,
  };
}

function getTenantAssetPath(input: {
  tenantId: string;
  templateId: string | null;
  extension: string;
}): string {
  const templateSegment = input.templateId || "draft";
  return `email-assets/${input.tenantId}/${templateSegment}/${crypto.randomUUID()}.${input.extension}`;
}

function isCloudinaryEnabled() {
  return serverEnv.NEXT_PUBLIC_CLOUDINARY_ENABLED === true;
}

async function uploadToCloudinary(input: {
  ctx: AuthenticatedContext;
  templateId: string | null;
  file: File;
}) {
  const cloudName = serverEnv.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
  const apiKey = serverEnv.NEXT_PUBLIC_CLOUDINARY_API_KEY;
  const apiSecret = serverEnv.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    throw new ApiResponseContractError(
      503,
      "Cloudinary image upload is enabled but not fully configured.",
    );
  }

  const publicId = crypto.randomUUID();
  const folder = `email-assets/${input.ctx.tenantId}/${
    input.templateId || "draft"
  }`;
  const signed = generateCloudinarySignature({
    folder,
    public_id: publicId,
  });
  const formData = new FormData();
  formData.set("file", input.file);
  formData.set("api_key", signed.apiKey);
  formData.set("timestamp", String(signed.timestamp));
  formData.set("folder", folder);
  formData.set("public_id", publicId);
  formData.set("signature", signed.signature);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${signed.cloudName}/image/upload`,
    {
      method: "POST",
      body: formData,
    },
  );

  if (!response.ok) {
    throw new ApiHttpError(502, "Cloudinary image upload failed.");
  }

  const body = (await response.json()) as {
    secure_url?: string;
    public_id?: string;
  };
  if (!body.secure_url) {
    throw new ApiHttpError(502, "Cloudinary did not return an image URL.");
  }

  return {
    provider: "cloudinary" as const,
    url: body.secure_url,
    path: body.public_id ?? `${folder}/${publicId}`,
  };
}

async function uploadToSupabaseStorage(input: {
  ctx: AuthenticatedContext;
  templateId: string | null;
  verified: VerifiedImageFile;
}) {
  const { client, error } = getAdminClient();
  if (!client) {
    throw new ApiHttpError(503, error || "Admin client unavailable");
  }

  const path = getTenantAssetPath({
    tenantId: input.ctx.tenantId,
    templateId: input.templateId,
    extension: input.verified.extension,
  });
  const { error: uploadError } = await client.storage
    .from(SUPABASE_EMAIL_ASSETS_BUCKET)
    .upload(path, input.verified.file, {
      contentType: input.verified.contentType,
      upsert: false,
    });

  if (uploadError) {
    throw new ApiHttpError(502, uploadError.message);
  }

  const { data } = client.storage
    .from(SUPABASE_EMAIL_ASSETS_BUCKET)
    .getPublicUrl(path);

  return {
    provider: "supabase" as const,
    url: data.publicUrl,
    path,
  };
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireAdminContext(request);
    const formData = await readForm(request);
    const templateId = parseTemplateId(formData.get("templateId"));
    const verified = await validateImageFile(formData.get("file"));
    const uploaded = isCloudinaryEnabled()
      ? await uploadToCloudinary({ ctx, templateId, file: verified.file })
      : await uploadToSupabaseStorage({ ctx, templateId, verified });

    return NextResponse.json(
      {
        success: true,
        url: uploaded.url,
        asset: {
          ...uploaded,
          contentType: verified.contentType,
          size: verified.file.size,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
