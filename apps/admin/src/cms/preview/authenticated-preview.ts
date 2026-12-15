import { serializePublishedPageLike } from "./serialize-published-page";

import type { JsonBodyValue } from "../../../lib/value-guards";

export const WEB_STUDIO_PREVIEW_COLLECTIONS = ["pages"] as const;

export type WebStudioPreviewCollection =
  (typeof WEB_STUDIO_PREVIEW_COLLECTIONS)[number];

export type WebStudioPreviewDocument = {
  content?: JsonBodyValue;
  family?: JsonBodyValue;
  fundId?: JsonBodyValue;
  id?: JsonBodyValue;
  layout?: JsonBodyValue;
  missionaryId?: JsonBodyValue;
  slug?: JsonBodyValue;
  summary?: JsonBodyValue;
  title?: JsonBodyValue;
};

type WebStudioPreviewModel = {
  content?: unknown;
  id: string;
  layout?: unknown;
  summary: string | null;
  title: string;
};

export function isWebStudioPreviewCollection(
  value: string,
): value is WebStudioPreviewCollection {
  return WEB_STUDIO_PREVIEW_COLLECTIONS.some((entry) => entry === value);
}

export function getWebStudioPreviewCollectionLabel(
  _collection: WebStudioPreviewCollection,
) {
  return "Page";
}

export function buildWebStudioPreviewModel({
  doc,
}: {
  collection: WebStudioPreviewCollection;
  doc: WebStudioPreviewDocument;
}): WebStudioPreviewModel {
  const page = serializePublishedPageLike(doc);

  return {
    content: page.content,
    id: page.id,
    layout: page.layout,
    summary: page.summary ?? null,
    title: page.title || "Untitled page",
  };
}
