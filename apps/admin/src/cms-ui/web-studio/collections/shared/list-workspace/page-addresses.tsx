"use client";

import { createContext } from "react";

import { isString } from "../../../../../../lib/value-guards";
import type { JsonBodyObject } from "../../../../../../lib/value-guards";
import { pageAddressFromParts } from "../../../../../cms/page-address";
import { documentReferenceId } from "../document-workspace/use-document-release-head";
import type { PagePublication } from "./page-publication";

export const PageAddressContext = createContext<ReadonlyMap<
  string,
  string
> | null>(null);

export const PageParentTitlesContext = createContext<ReadonlyMap<
  string,
  string
> | null>(null);

export type PageAddressRow = { id: string; doc: JsonBodyObject };

export function pageListAddress(
  row: PageAddressRow,
  publication: PagePublication | null,
  drafts: ReadonlyMap<string, string> | null,
) {
  const id = row.id.toLowerCase();
  const slug = isString(row.doc.slug) ? row.doc.slug.trim() : "";

  const parentId =
    documentReferenceId.parse(row.doc.parentPage)?.toLowerCase() ?? null;

  const livePath = publication?.paths?.[id];

  const parentPath = parentId ? (publication?.paths?.[parentId] ?? null) : null;

  if (livePath) {
    const planned =
      !parentId || parentPath ? pageAddressFromParts(slug, parentPath) : null;

    const state = publication?.states[id];

    const parentNeedsPublishing =
      Boolean(parentId) &&
      !parentPath &&
      publication?.status === "ready" &&
      (state === "older_version_public" ||
        state === "older_version_shared_by_link" ||
        livePath.slice(livePath.lastIndexOf("/") + 1) !== slug);

    return {
      kind: "live",
      path: livePath,
      planned,
      parentNeedsPublishing,
      parentId,
    } as const;
  }

  if (publication && parentId) {
    if (publication.status === "loading" && !(parentId in publication.states)) {
      return { kind: "loading", path: null, parentId } as const;
    }

    if (publication.status === "unavailable") {
      return { kind: "unavailable", path: null, parentId } as const;
    }

    const path = parentPath && pageAddressFromParts(slug, parentPath);

    if (path) {
      return { kind: "draft", path, parentId } as const;
    }

    if (publication.status === "ready") {
      return { kind: "unpublishedParent", path: null, parentId } as const;
    }
  }

  const path = drafts?.get(id) ?? drafts?.get(row.id);

  return { kind: "draft", path, parentId } as const;
}
