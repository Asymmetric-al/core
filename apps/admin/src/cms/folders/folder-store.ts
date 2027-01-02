import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { isNumber, isString } from "../../../lib/value-guards";
import { actorFind } from "../ports/actor-port";
import { idOf } from "../tenancy/reference-id";

import type { ActorDocument } from "../ports/actor-port";
import type { FolderNode } from "./rules";
import type { PayloadRequest, Where } from "payload";

type StoredPlacement = {
  pageId: string;
  folderId: string;
};

function parseFolderNode(doc: ActorDocument): FolderNode {
  const revision = isNumber(doc.revision)
    ? doc.revision
    : Number(doc.revision ?? 1);

  return {
    id: doc.id.toLowerCase(),
    name: isString(doc.name) ? doc.name : "",
    normalizedName: isString(doc.normalizedName) ? doc.normalizedName : "",
    parentId: idOf(doc.parent)?.toLowerCase() ?? null,
    revision:
      Number.isFinite(revision) && revision >= 1 ? Math.trunc(revision) : 1,
  };
}

function parsePlacement(doc: ActorDocument): StoredPlacement | null {
  const pageId = idOf(doc.page)?.toLowerCase();
  const folderId = idOf(doc.folder)?.toLowerCase();

  return pageId && folderId ? { pageId, folderId } : null;
}

export const MAX_SITE_FOLDERS = budgetLimit("folder.treeRows");

export async function readSiteFolders(
  req: PayloadRequest,
  siteId: string,
): Promise<FolderNode[] | null> {
  if (!MAX_SITE_FOLDERS) {
    return null;
  }

  const docs = await actorFind(req, {
    collection: "library-folders",
    limit: MAX_SITE_FOLDERS + 1,
    pagination: true,
    select: { name: true, normalizedName: true, parent: true, revision: true },
    where: {
      and: [{ site: { equals: siteId } }, { locale: { equals: "en" } }],
    },
  });

  if (docs.length > MAX_SITE_FOLDERS) {
    return null;
  }

  return docs
    .map(parseFolderNode)
    .sort(
      (left, right) =>
        left.normalizedName.localeCompare(right.normalizedName) ||
        left.id.localeCompare(right.id),
    );
}

async function readPlacements(
  req: PayloadRequest,
  siteId: string,
  where: Where,
): Promise<StoredPlacement[]> {
  const docs = await actorFind(req, {
    collection: "library-placements",
    where: {
      and: [{ site: { equals: siteId } }, { locale: { equals: "en" } }, where],
    },
  });

  return docs
    .map(parsePlacement)
    .filter((entry): entry is StoredPlacement => entry !== null);
}

export async function readFolderPageIds(
  req: PayloadRequest,
  siteId: string,
  folderId: string,
): Promise<string[]> {
  const placements = await readPlacements(req, siteId, {
    folder: { equals: folderId },
  });

  return placements.map(({ pageId }) => pageId);
}

export async function readPageFolders(
  req: PayloadRequest,
  siteId: string,
  pageIds: readonly string[],
): Promise<Map<string, string>> {
  if (pageIds.length === 0) {
    return new Map();
  }

  const placements = await readPlacements(req, siteId, {
    page: { in: [...pageIds] },
  });

  return new Map(placements.map(({ pageId, folderId }) => [pageId, folderId]));
}

export async function readSitePages(
  req: PayloadRequest,
  siteId: string,
  pageIds: readonly string[],
): Promise<Map<string, { ordinary: boolean }>> {
  if (pageIds.length === 0) {
    return new Map();
  }

  const docs = await actorFind(req, {
    collection: "pages",
    draft: true,
    where: {
      and: [{ site: { equals: siteId } }, { id: { in: [...pageIds] } }],
    },
    select: { family: true },
  });

  return new Map(
    docs.map(({ id, family }) => [
      id.toLowerCase(),
      { ordinary: family === "standard" || family === "article" },
    ]),
  );
}
