"use client";

import { useState } from "react";

import type { LibraryFolders } from "./use-library-folders";

export function useFolderNow(library: LibraryFolders, folderId: string) {
  const now = library.tree.byId.get(folderId);
  const parent = now?.parentId ? library.tree.byId.get(now.parentId) : null;
  const [atOpening] = useState(now);
  const [originalPath] = useState(parent?.pathLabel);
  const name = now?.name ?? atOpening?.name ?? "";

  if (!now || !atOpening) {
    return { now, name, changes: [`“${name}” is no longer there.`] };
  }

  return {
    now,
    name,
    changes: [
      ...(now.name === atOpening.name
        ? []
        : [`This folder is now called “${now.name}”.`]),
      ...(now.parentId === atOpening.parentId &&
      originalPath === parent?.pathLabel
        ? []
        : [
            parent
              ? `This folder is now inside “${parent.pathLabel}”.`
              : "This folder is now at the top level.",
          ]),
    ],
  };
}
