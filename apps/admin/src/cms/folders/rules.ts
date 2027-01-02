import { createHash } from "node:crypto";

import { MAX_FOLDER_DEPTH } from "./name-rules";

export {
  MAX_BULK_MOVE_ITEMS,
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_NAME_LENGTH,
  normalizeFolderName,
  validateFolderName,
} from "./name-rules";

export type { FolderNameValidation } from "./name-rules";

export type FolderNode = {
  id: string;
  name: string;
  normalizedName: string;
  parentId: string | null;
  revision: number;
};

export type PlacementCheck =
  | { ok: true }
  | { ok: false; code: "cycle" | "max_depth" | "not_found" };

export type RemovalCollision = {
  childFolderId: string;
  childName: string;
  existingFolderId: string;
  existingName: string;
};

export type RemovalPlan = {
  siteId: string;
  folder: {
    id: string;
    name: string;
    parentId: string | null;
    revision: number;
  };
  destination: {
    id: string | null;
    name: string | null;
  };
  directPageIds: string[];
  childFolderIds: string[];
  itemCount: number;
  childFolderCount: number;
  collisions: RemovalCollision[];
  canRemove: boolean;
  consequenceDigest: string;
};

function byIdMap(folders: readonly FolderNode[]): Map<string, FolderNode> {
  return new Map(folders.map((folder) => [folder.id, folder]));
}

export function folderDepth(
  folderId: string,
  folders: readonly FolderNode[],
): number {
  const byId = byIdMap(folders);
  let current = byId.get(folderId);
  let depth = 0;
  const seen = new Set<string>();

  while (current) {
    if (seen.has(current.id)) {
      return MAX_FOLDER_DEPTH + 1;
    }

    seen.add(current.id);
    depth += 1;
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }

  return depth;
}

export function subtreeHeight(
  folderId: string,
  folders: readonly FolderNode[],
): number {
  const children = new Map<string, string[]>();

  for (const folder of folders) {
    if (folder.parentId) {
      const list = children.get(folder.parentId) ?? [];
      list.push(folder.id);
      children.set(folder.parentId, list);
    }
  }

  const seen = new Set<string>();

  const measure = (id: string): number => {
    if (seen.has(id)) {
      return MAX_FOLDER_DEPTH + 1;
    }

    seen.add(id);
    const direct = children.get(id) ?? [];

    if (direct.length === 0) {
      return 1;
    }

    let deepest = 0;

    for (const childId of direct) {
      const childDepth = measure(childId);

      if (childDepth > deepest) {
        deepest = childDepth;
      }
    }

    return 1 + deepest;
  };

  return measure(folderId);
}

export function canPlaceFolderUnder(
  movingFolderId: string | null,
  targetParentId: string | null,
  folders: readonly FolderNode[],
): PlacementCheck {
  const byId = byIdMap(folders);

  if (targetParentId !== null && !byId.has(targetParentId)) {
    return { ok: false, code: "not_found" };
  }

  if (movingFolderId !== null && targetParentId !== null) {
    if (movingFolderId === targetParentId) {
      return { ok: false, code: "cycle" };
    }

    let ancestor: FolderNode | undefined = byId.get(targetParentId);
    const seen = new Set<string>();

    while (ancestor) {
      if (ancestor.id === movingFolderId) {
        return { ok: false, code: "cycle" };
      }

      if (seen.has(ancestor.id)) {
        return { ok: false, code: "cycle" };
      }

      seen.add(ancestor.id);
      ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
    }
  }

  const parentDepth =
    targetParentId === null ? 0 : folderDepth(targetParentId, folders);

  const height =
    movingFolderId === null ? 1 : subtreeHeight(movingFolderId, folders);

  if (parentDepth + height > MAX_FOLDER_DEPTH) {
    return { ok: false, code: "max_depth" };
  }

  return { ok: true };
}

export function formatFolderPath(
  folderId: string,
  folders: readonly FolderNode[],
): string {
  const byId = byIdMap(folders);
  const parts: string[] = [];
  const seen = new Set<string>();
  let current = byId.get(folderId);

  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    parts.unshift(current.name);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }

  return parts.join(" / ");
}

export function findSiblingCollision(
  folders: readonly FolderNode[],
  parentId: string | null,
  normalizedName: string,
  excludeFolderId?: string,
): FolderNode | null {
  return (
    folders.find(
      (folder) =>
        folder.parentId === parentId &&
        folder.normalizedName === normalizedName &&
        folder.id !== excludeFolderId,
    ) ?? null
  );
}

export function buildRemovalPlan({
  siteId,
  folderId,
  folders,
  directPageIds,
}: {
  siteId: string;
  folderId: string;
  folders: readonly FolderNode[];
  directPageIds: readonly string[];
}): RemovalPlan | null {
  const byId = byIdMap(folders);
  const target = byId.get(folderId);

  if (!target) {
    return null;
  }

  const destinationParent = target.parentId
    ? (byId.get(target.parentId) ?? null)
    : null;

  const destinationId = destinationParent ? destinationParent.id : null;
  const destinationName = destinationParent ? destinationParent.name : null;

  const sortedPageIds = [...directPageIds].sort((a, b) => a.localeCompare(b));

  const childFolders = folders
    .filter((folder) => folder.parentId === folderId)
    .sort((a, b) => a.id.localeCompare(b.id));

  const destinationSiblings = folders
    .filter(
      (folder) => folder.parentId === destinationId && folder.id !== folderId,
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const siblingByKey = new Map(
    destinationSiblings.map((sibling) => [sibling.normalizedName, sibling]),
  );

  const collisions: RemovalCollision[] = [];

  for (const child of childFolders) {
    const existing = siblingByKey.get(child.normalizedName);

    if (existing) {
      collisions.push({
        childFolderId: child.id,
        childName: child.name,
        existingFolderId: existing.id,
        existingName: existing.name,
      });
    }
  }

  const consequenceDigest = createHash("sha256")
    .update(
      JSON.stringify({
        siteId,
        folderId: target.id,
        revision: target.revision,
        parentId: destinationId,
        parentRevision: destinationParent?.revision ?? null,
        directPageIds: sortedPageIds,
        childFolders: childFolders.map((child) => ({
          id: child.id,
          revision: child.revision,
          normalizedName: child.normalizedName,
        })),
        destinationSiblingKeys: destinationSiblings.map(
          (sibling) => sibling.normalizedName,
        ),
      }),
    )
    .digest("hex");

  return {
    siteId,
    folder: {
      id: target.id,
      name: target.name,
      parentId: destinationId,
      revision: target.revision,
    },
    destination: {
      id: destinationId,
      name: destinationName,
    },
    directPageIds: sortedPageIds,
    childFolderIds: childFolders.map((child) => child.id),
    itemCount: sortedPageIds.length,
    childFolderCount: childFolders.length,
    collisions,
    canRemove: collisions.length === 0,
    consequenceDigest,
  };
}
