import { z } from "zod";

import { withAppBasePath } from "./app-base-path";

const CUSTODY_IMAGE =
  /^(?:\/(?:admin|missionary))?\/api\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\?variant=(w320|w960|w1600)?)?$/i;

const LEGACY_CARE_STORAGE_PATH =
  /^\/storage\/v1\/object\/public\/document-uploads\/editor\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpe?g|webp|gif)$/i;

const imageAddressSchema = z.string();

export function custodyImagePath(src: unknown): string | null {
  const address = imageAddressSchema.safeParse(src);

  if (!address.success) {
    return null;
  }

  const [, assetId, variant] = CUSTODY_IMAGE.exec(address.data) ?? [];

  if (assetId === undefined) {
    return null;
  }

  const path = `/api/media/${assetId.toLowerCase()}`;

  return variant === undefined || variant === ""
    ? path
    : `${path}?variant=${variant.toLowerCase()}`;
}

export function custodyImageSource(src: unknown): string | null {
  const path = custodyImagePath(src);

  return path ? withAppBasePath(path) : null;
}

export function legacyCareImageSource(src: unknown): string | null {
  const address = imageAddressSchema.safeParse(src);

  if (!address.success) {
    return null;
  }

  const configured = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  if (!configured) {
    return null;
  }

  try {
    const storage = new URL(configured);
    const parsed = new URL(address.data);

    if (
      parsed.origin !== storage.origin ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      !LEGACY_CARE_STORAGE_PATH.test(parsed.pathname)
    ) {
      return null;
    }

    return parsed.href;
  } catch {
    return null;
  }
}

export function careImageSource(src: unknown): string | null {
  return custodyImageSource(src) ?? legacyCareImageSource(src);
}
