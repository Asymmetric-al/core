"use client";

import type { DocumentReleaseHead } from "./use-document-release-head";
import type { WebStudioCollectionConfig } from "../../config";

export function publishedPageURL(
  head:
    | Pick<DocumentReleaseHead, "status" | "path" | "visibility">
    | null
    | undefined,
  siteHost: string | null | undefined,
): string | null {
  if (
    !siteHost ||
    !head ||
    head.status !== "live" ||
    head.visibility === "not_shown" ||
    !head.path ||
    !head.path.startsWith("/")
  ) {
    return null;
  }

  return `https://${siteHost}${head.path}`;
}

export function usePublishedPageURL(
  studioConfig: WebStudioCollectionConfig,
  head: DocumentReleaseHead | null | undefined,
  siteHost: string | null | undefined,
): string | null {
  return studioConfig.slug === "pages"
    ? publishedPageURL(head, siteHost)
    : null;
}
