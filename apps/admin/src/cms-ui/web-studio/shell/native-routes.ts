import { isString } from "../../../../lib/value-guards";
import {
  WEB_STUDIO_COLLECTION_CONFIGS,
  getEnabledWebStudioCollections,
  isWebStudioCollectionSlug,
} from "../collections/config";

import type { WebStudioCollectionSlug } from "../collections/config";

const ADMIN_ROUTE = "/web-studio";

function documentSubviewLabel(subView: string): string {
  switch (subView) {
    case "api": {
      return "API";
    }

    case "preview": {
      return "Live preview";
    }

    case "versions": {
      return "Versions";
    }

    default: {
      return "Document";
    }
  }
}

function rootViewLabel(area: string): string | undefined {
  return area === "account" ? "Account" : undefined;
}

function segmentsAfterAdmin(pathname: string): string[] | null {
  const trimmed = pathname.replace(/\/+$/, "");

  if (trimmed !== ADMIN_ROUTE && !trimmed.startsWith(`${ADMIN_ROUTE}/`)) {
    return null;
  }

  return trimmed
    .slice(ADMIN_ROUTE.length)
    .split("/")
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment));
}

function isEnabledNativeCollection(
  slug: string | undefined,
): slug is WebStudioCollectionSlug {
  return getEnabledWebStudioCollections().some(
    (collection) => collection.slug === slug,
  );
}

/** Routes with their own StudioLayout must not render template chrome twice. */
export function isWebStudioNativeTemplateRoute(pathname: string): boolean {
  const segments = segmentsAfterAdmin(pathname);

  if (!segments) {
    return false;
  }

  if (segments.length === 0) {
    return true;
  }

  if (segments.length === 1 && segments[0] === "account") {
    return true;
  }

  const [area, collection, documentId, ...rest] = segments;

  if (area !== "collections" || !isEnabledNativeCollection(collection)) {
    return false;
  }

  if (documentId === undefined) {
    return true;
  }

  // The trash list renders the native list view itself; a trashed document
  // (`trash/<id>`) keeps Payload's restore / delete-permanently view.
  if (documentId === "trash") {
    return rest.length === 0;
  }

  return rest.length === 0;
}

export type WebStudioStockRouteLabels = {
  sectionLabel?: string;
  sectionHref?: string;
  currentLabel?: string;
};

/**
 * Breadcrumb labels for a stock Payload screen. `collectionLabels` carries
 * Payload's plural labels for collections Web Studio does not own; Studio
 * collections use their configured section labels and the administration
 * lists their rail titles. Document titles are not
 * known outside the document view, so a document reads "Document".
 */
export function describeWebStudioStockRoute(
  pathname: string,
  collectionLabels: Record<string, string>,
): WebStudioStockRouteLabels {
  const segments = segmentsAfterAdmin(pathname) ?? [];
  const [area, collection, documentId, subView] = segments;

  if (area !== "collections" || !collection) {
    const label = area ? rootViewLabel(area) : undefined;

    return label ? { sectionLabel: label } : {};
  }

  const studioConfig = isWebStudioCollectionSlug(collection)
    ? WEB_STUDIO_COLLECTION_CONFIGS[collection]
    : undefined;

  const sectionLabel =
    studioConfig?.sectionLabel ?? collectionLabels[collection] ?? collection;

  if (!documentId) {
    return { sectionLabel };
  }

  let currentLabel = "Document";

  if (documentId === "trash") {
    currentLabel = "Trash";
  } else if (subView) {
    currentLabel = documentSubviewLabel(subView);
  }

  return {
    sectionLabel,
    sectionHref: `${ADMIN_ROUTE}/collections/${collection}`,
    currentLabel,
  };
}

/**
 * The document a stock sub-view (Versions, API) belongs to, from Payload's
 * own step nav (collection › document › view), so the bar can name it as
 * Payload's breadcrumb did. Null on the document itself, or before Payload
 * has set the trail.
 */
export function documentCrumbFromStepNav(
  stepNav: readonly { label?: unknown; url?: string }[],
  pathname: string,
): { label: string; href: string } | null {
  const [area, collection, documentId, subView] =
    segmentsAfterAdmin(pathname) ?? [];

  if (area !== "collections" || !collection || !documentId || !subView) {
    return null;
  }

  const href = `${ADMIN_ROUTE}/collections/${collection}/${documentId}`;
  const item = stepNav.find((entry) => entry.url === href);

  return item && isString(item.label) && item.label
    ? { label: item.label, href }
    : null;
}
