import { z } from "zod";

import { withAppBasePath } from "./app-base-path";

const CUSTODY_IMAGE =
  /^(?:\/(?:admin|missionary))?\/api\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\?variant=(w320|w960|w1600)?)?$/i;

const LEGACY_CARE_STORAGE_PATH =
  /^\/storage\/v1\/object\/public\/document-uploads\/editor\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpe?g|webp|gif)$/i;

function mediaPath(address: string): string | null {
  const [, assetId, variant] = CUSTODY_IMAGE.exec(address) ?? [];

  if (assetId === undefined) {
    return null;
  }

  const path = `/api/media/${assetId.toLowerCase()}`;

  return variant === undefined || variant === ""
    ? path
    : `${path}?variant=${variant.toLowerCase()}`;
}

function mediaSource(address: string): string | null {
  const path = mediaPath(address);

  return path ? withAppBasePath(path) : null;
}

const custodyPath = z.string().transform(mediaPath).catch(null);

export const custodyImagePath = custodyPath.parse.bind(custodyPath);

const custodyAddress = z.string().transform(mediaSource).catch(null);

export const custodyImageSource = custodyAddress.parse.bind(custodyAddress);

export function legacyCareImageSource(address: string): string | null {
  const configured = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  if (!configured) {
    return null;
  }

  try {
    const storage = new URL(configured);
    const parsed = new URL(address);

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

const careAddress = z
  .string()
  .transform(
    (address) => mediaSource(address) ?? legacyCareImageSource(address),
  )
  .catch(null);

export const careImageSource = careAddress.parse.bind(careAddress);
