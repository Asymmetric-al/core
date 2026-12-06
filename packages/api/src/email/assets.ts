import {
  getAuthContext,
  requireTenantAdministrator,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import { serverEnv } from "@asym/env";
import { generateCloudinarySignature } from "@asym/lib/cloudinary-server";
import { type NextRequest, NextResponse } from "next/server";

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

const ALLOWED_IMAGE_TYPES: readonly ProfileImageType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];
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
  const head = new Uint8Array(await value.slice(0, 12).arrayBuffer());
  const detectedType = detectImageType(head);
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
  return {
    file: value,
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
    const verified = await validateImageFile(formData.get("file"));
    const templateIdValue = formData.get("templateId");
    const templateId =
      typeof templateIdValue === "string" && templateIdValue.trim()
        ? templateIdValue.trim()
        : null;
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
