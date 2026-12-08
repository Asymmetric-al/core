import { withAppBasePath } from "./app-base-path";

const CUSTODY_IMAGE =
  /^(?:\/(?:admin|missionary))?\/api\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\?variant=(w320|w960|w1600)?)?$/i;

export function custodyImagePath(src: unknown): string | null {
  if (typeof src !== "string") return null;
  const match = CUSTODY_IMAGE.exec(src);
  if (!match) return null;
  const path = `/api/media/${match[1]!.toLowerCase()}`;
  return match[2] ? `${path}?variant=${match[2].toLowerCase()}` : path;
}

export function custodyImageSource(src: unknown): string | null {
  const path = custodyImagePath(src);
  return path ? withAppBasePath(path) : null;
}
