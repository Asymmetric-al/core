import { withAppBasePath } from "@asym/database/document-reload";

import { isNumber, isString } from "../../../../lib/value-guards";
import { pageAddressFromParts } from "../../../cms/page-address";

import type { GeneratePreviewURL } from "payload";
import type { WebStudioPreviewCollection } from "../../../cms/preview/authenticated-preview";

export { resolveDonorOrigin } from "./resolve-donor-origin";

/**
 * Resolves the public donor URL for a published CMS page slug (matches `[...cmsSlug]` routing).
 */
export function buildDonorPreviewPathForPageSlug(
  slug: string,
  parentPath?: string | null,
): string {
  return pageAddressFromParts(slug, parentPath) ?? "/";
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
  collectionSlug: WebStudioPreviewCollection;
  id: string | number;
}): string {
  return withAppBasePath(
    `/web-studio/preview/${encodeURIComponent(collectionSlug)}/${encodeURIComponent(
      String(id),
    )}`,
  );
}

export function createWebStudioAuthenticatedPreviewURL(
  collectionSlug: WebStudioPreviewCollection,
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
