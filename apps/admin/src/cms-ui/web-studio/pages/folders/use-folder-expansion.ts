"use client";

import { useState } from "react";

import type { FolderTree } from "./folder-api";

const without = (ids: ReadonlySet<string>, id: string) =>
  new Set([...ids].filter((known) => known !== id));

const flipped = (ids: ReadonlySet<string>, id: string) =>
  ids.has(id) ? without(ids, id) : new Set([...ids, id]);

export function useFolderExpansion(
  tree: FolderTree,
  openFolderId: string | null,
) {
  const [filter, setFilterText] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const [closedInFilter, setClosedInFilter] = useState<ReadonlySet<string>>(
    new Set(),
  );

  const [arrivedAt, setArrivedAt] = useState<string | null>(null);
  const openFolder = openFolderId ? tree.byId.get(openFolderId) : undefined;

  if (arrivedAt !== openFolderId && (openFolderId === null || openFolder)) {
    setArrivedAt(openFolderId);
    setExpanded(new Set([...expanded, ...(openFolder?.ancestorIds ?? [])]));
  }

  const filtering = filter.trim() !== "";

  return {
    filter,
    setFilter: (text: string) => {
      setFilterText(text);
      setClosedInFilter(new Set());
    },
    isExpanded: (id: string) =>
      filtering ? !closedInFilter.has(id) : expanded.has(id),
    toggle: (id: string) =>
      filtering
        ? setClosedInFilter((ids) => flipped(ids, id))
        : setExpanded((ids) => flipped(ids, id)),
    reveal: (parentId: string | null) => {
      if (parentId !== null) {
        const above = tree.byId.get(parentId)?.ancestorIds ?? [];
        setExpanded((ids) => new Set([...ids, ...above, parentId]));
      }
    },
  };
}

export type FolderExpansion = ReturnType<typeof useFolderExpansion>;
