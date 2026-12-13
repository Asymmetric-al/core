import { withAppBasePath } from "./app-base-path";

const CUSTODY_IMAGE =
  /^(?:\/(?:admin|missionary))?\/api\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\?variant=(w320|w960|w1600)?)?$/i;

const LEGACY_CARE_STORAGE_PATH =
  /^\/storage\/v1\/object\/public\/document-uploads\/editor\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpe?g|webp|gif)$/i;

export function custodyImagePath(src: unknown): string | null {
  if (typeof src !== "string") {
    return null;
  }

  const match = CUSTODY_IMAGE.exec(src);

  if (!match) {
    return null;
  }

  const path = `/api/media/${match[1]!.toLowerCase()}`;

  return match[2] ? `${path}?variant=${match[2].toLowerCase()}` : path;
}

export function custodyImageSource(src: unknown): string | null {
  const path = custodyImagePath(src);

  return path ? withAppBasePath(path) : null;
}

export function legacyCareImageSource(src: unknown): string | null {
  if (typeof src !== "string") {
    return null;
  }

  const configured = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  if (!configured) {
    return null;
  }

  try {
    const storage = new URL(configured);
    const parsed = new URL(src);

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
