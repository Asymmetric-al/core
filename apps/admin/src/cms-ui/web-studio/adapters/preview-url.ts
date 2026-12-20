import { withAppBasePath } from "@asym/database/document-reload";

import { isNumber, isString } from "../../../../lib/value-guards";

import type { GeneratePreviewURL } from "payload";

export { resolveDonorOrigin } from "./resolve-donor-origin";

type PreviewCollectionSlug = "pages";

function normalizeSlugPath(slug: string) {
  const trimmed = slug.trim();

  if (!trimmed || trimmed === "home") {
    return "";
  }

  return trimmed
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Resolves the public donor URL for a published CMS page slug (matches `[...cmsSlug]` routing).
 */
export function buildDonorPreviewPathForPageSlug(slug: string): string {
  const path = normalizeSlugPath(slug);

  return path ? `/${path}` : "/";
}

function readDocumentId(doc: Parameters<GeneratePreviewURL>[0]) {
  if (isString(doc.id) || isNumber(doc.id)) {
    return String(doc.id);
  }

  return null;
}

export function buildWebStudioAuthenticatedPreviewPath({
  collectionSlug,
  id,
}: {
  collectionSlug: PreviewCollectionSlug;
  id: string | number;
}): string {
  return withAppBasePath(
    `/web-studio/preview/${encodeURIComponent(collectionSlug)}/${encodeURIComponent(
      String(id),
    )}`,
  );
}

export function createWebStudioAuthenticatedPreviewURL(
  collectionSlug: PreviewCollectionSlug,
): GeneratePreviewURL {
  return (doc) => {
    const id = readDocumentId(doc);

    if (!id) {
      return withAppBasePath(
        `/web-studio/collections/${encodeURIComponent(collectionSlug)}`,
      );
    }

    return buildWebStudioAuthenticatedPreviewPath({ collectionSlug, id });
  };
}

/**
 * Payload `admin.preview` handler for the Pages collection.
 * Opens the authenticated Web Studio preview route. Public donor routes stay
 * published-only and never receive draft content.
 */
export const pagesGeneratePreviewURL =
  createWebStudioAuthenticatedPreviewURL("pages");
