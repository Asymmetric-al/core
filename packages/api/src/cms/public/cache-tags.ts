import type { PublicRequestContext } from "./context";

export const PUBLIC_CONTENT_CACHE_LIFE_PROFILE = "public-content";

export const PUBLIC_CACHE_TAG_MAX_BYTES = 256;

const TAG_PREFIX = "public-cms";
const SEGMENT_MAX_LENGTH = 64;

export function sanitizeCacheTagSegment(value: string | number): string {
  const normalized = String(value)
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, "-");

  return normalized.slice(0, SEGMENT_MAX_LENGTH);
}

export function publicTenantCacheTag(context: PublicRequestContext): string {
  return `${TAG_PREFIX}:tenant:${sanitizeCacheTagSegment(context.cmsTenantId)}`;
}

export function publicCollectionCacheTag(
  context: PublicRequestContext,
  collection: string,
): string {
  return `${publicTenantCacheTag(context)}:collection:${sanitizeCacheTagSegment(collection)}`;
}

export function publicDocumentCacheTag(
  context: PublicRequestContext,
  collection: string,
  documentId: string | number,
): string {
  return `${publicCollectionCacheTag(context, collection)}:doc:${sanitizeCacheTagSegment(documentId)}`;
}

export function publicSiteCacheTag(
  context: PublicRequestContext,
): string | null {
  if (!context.siteId) {
    return null;
  }

  return `${TAG_PREFIX}:site:${sanitizeCacheTagSegment(context.siteId)}`;
}

export function publicSiteGenerationTag(
  siteId: string,
  generation: number,
): string {
  return `${TAG_PREFIX}:site:${sanitizeCacheTagSegment(siteId)}:gen:${sanitizeCacheTagSegment(generation)}`;
}

export function publicLocaleCacheTag(
  _context: PublicRequestContext,
  locale: string | null,
): string | null {
  if (!locale) {
    return null;
  }

  return `${TAG_PREFIX}:locale:${sanitizeCacheTagSegment(locale)}`;
}

export type PublishedReadCacheTagInput = {
  context: PublicRequestContext;
  collection: string;
  documentId?: string | number;
  locale?: string | null;
};

export function buildPublishedReadCacheTags(
  input: PublishedReadCacheTagInput,
): string[] {
  const { context, collection, documentId, locale } = input;

  const tags: string[] = [
    publicTenantCacheTag(context),
    publicCollectionCacheTag(context, collection),
  ];

  if (documentId !== undefined) {
    tags.push(publicDocumentCacheTag(context, collection, documentId));
  }

  const siteTag = publicSiteCacheTag(context);

  if (siteTag !== null) {
    tags.push(siteTag);
  }

  const localeTag = publicLocaleCacheTag(context, locale ?? null);

  if (localeTag !== null) {
    tags.push(localeTag);
  }

  return tags;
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
