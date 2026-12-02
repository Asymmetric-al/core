"use client";

import { resolveConfiguredDonorOrigin } from "../../../adapters/resolve-donor-origin";

import type { DocumentReleaseHead } from "./use-document-release-head";
import type { WebStudioCollectionConfig } from "../../config";

export function usePublishedPageURL(
  studioConfig: WebStudioCollectionConfig,
  head: DocumentReleaseHead | null | undefined,
): string | null {
  const origin = resolveConfiguredDonorOrigin();
  if (
    !origin ||
    studioConfig.slug !== "pages" ||
    !head ||
    head.status !== "live" ||
    !head.path ||
    !head.path.startsWith("/")
  ) {
    return null;
  }
  return `${origin}${head.path}`;
}
