import { placePages } from "../ports/service-port";
import {
  FOLDER_NOT_FOUND,
  refuseCommand,
  requireChangedRows,
} from "./command-outcome";
import { recordContentsChange } from "./command-record";
import { readPageFolders, readSitePages } from "./folder-store";

import type {
  FolderCommandOutcome,
  FolderCommandRefusal,
  FolderCommandScope,
} from "./command-outcome";
import type { FolderNode } from "./rules";
import type { PayloadRequest } from "payload";

type MoveItemsCommand = {
  targetFolderId: string | null;
  items: readonly { pageId: string; expectedFolderId: string | null }[];
};

function refuseMovedItems(stalePageIds: string[]): FolderCommandRefusal {
  return refuseCommand(409, {
    code: "stale_state",
    error:
      "One or more selected items moved before this change ran. Refresh and try again.",
    stalePageIds,
  });
}

function refuseRequest(
  { targetFolderId, items }: MoveItemsCommand,
  folders: readonly FolderNode[],
): FolderCommandRefusal | null {
  if (new Set(items.map((item) => item.pageId)).size !== items.length) {
    return refuseCommand(400, {
      code: "duplicate_item",
      error: "Each selected item can appear only once.",
    });
  }

  if (
    targetFolderId !== null &&
    !folders.some((folder) => folder.id === targetFolderId)
  ) {
    return refuseCommand(404, { code: "not_found", error: FOLDER_NOT_FOUND });
  }

  return null;
}

async function refusePages(
  req: PayloadRequest,
  siteId: string,
  pageIds: readonly string[],
): Promise<FolderCommandRefusal | null> {
  const pages = await readSitePages(req, siteId, pageIds);

  if (!pageIds.every((id) => pages.has(id))) {
    return refuseCommand(404, {
      code: "not_found",
      error: "One or more selected items aren’t available on this website.",
    });
  }

  if (!pageIds.every((id) => pages.get(id)?.ordinary)) {
    return refuseCommand(400, {
      code: "ineligible_family",
      error: "Only ordinary pages and articles can be organized in folders.",
    });
  }

  return null;
}

async function refusePlaces(
  req: PayloadRequest,
  siteId: string,
  items: MoveItemsCommand["items"],
): Promise<FolderCommandRefusal | null> {
  const folderByPage = await readPageFolders(
    req,
    siteId,
    items.map((item) => item.pageId),
  );

  const stalePageIds = items
    .filter(
      (item) =>
        (folderByPage.get(item.pageId) ?? null) !== item.expectedFolderId,
    )
    .map((item) => item.pageId);

  return stalePageIds.length > 0 ? refuseMovedItems(stalePageIds) : null;
}

async function writePlaces(
  req: PayloadRequest,
  { tenant, siteId }: FolderCommandScope,
  { targetFolderId, items }: MoveItemsCommand,
) {
  const pageIds = items
    .filter((item) => item.expectedFolderId !== targetFolderId)
    .map((item) => item.pageId);

  if (pageIds.length > 0) {
    requireChangedRows(
      await placePages(req, {
        tenant,
        site: siteId,
        pageIds,
        folderId: targetFolderId,
      }),
      pageIds.length,
      refuseMovedItems(pageIds),
    );
  }
}

export async function moveItems(
  req: PayloadRequest,
  scope: FolderCommandScope,
  command: MoveItemsCommand,
  folders: readonly FolderNode[],
): Promise<FolderCommandOutcome> {
  const { siteId } = scope;
  const { targetFolderId, items } = command;
  const pageIds = items.map((item) => item.pageId);

  const refusal =
    refuseRequest(command, folders) ??
    (await refusePages(req, siteId, pageIds)) ??
    (await refusePlaces(req, siteId, items));

  if (refusal) {
    return refusal;
  }

  await writePlaces(req, scope, command);

  return await recordContentsChange(req, scope, {
    collection: "library-placements",
    documentId: targetFolderId ?? siteId,
    consequenceDigest: null,
    log: {
      action: "move_items",
      folderId: targetFolderId,
      fromParentId: null,
      toParentId: targetFolderId,
      itemCount: pageIds.length,
      childFolderCount: 0,
      revision: null,
    },
    body: {
      action: "moveItems",
      siteId,
      targetFolderId,
      movedCount: pageIds.length,
      pageIds,
    },
  });
}
