import { budgetLimit } from "@asym/lib/cms/capacity-profile";

export const PUBLIC_CACHE_TAG_MAX_BYTES = budgetLimit("public.cacheTagBytes");

const TAG_PREFIX = "public-cms";
const SEGMENT_MAX_LENGTH = budgetLimit("public.cacheSegmentCharacters");

function sanitizeCacheTagSegment(value: string | number): string {
  const normalized = String(value)
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, "-");

  return normalized.slice(0, SEGMENT_MAX_LENGTH);
}

export function publicSiteGenerationTag(
  siteId: string,
  generation: number,
): string {
  return `${TAG_PREFIX}:site:${sanitizeCacheTagSegment(siteId)}:gen:${sanitizeCacheTagSegment(generation)}`;
}

export function isValidPublicCacheTag(tag: string): boolean {
  const byteLength = new TextEncoder().encode(tag).length;

  if (byteLength === 0 || byteLength > PUBLIC_CACHE_TAG_MAX_BYTES) {
    return false;
  }

  if (!tag.startsWith(`${TAG_PREFIX}:`)) {
    return false;
  }

  const segments = tag.split(":");

  return segments.every((segment) => /^[a-z0-9_-]+$/.test(segment));
}
