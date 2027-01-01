import { actorDelete } from "../ports/actor-port";
import {
  liftSubfolders,
  moveFolderPages,
  releaseFolderName,
} from "../ports/service-port";
import {
  FOLDER_NOT_FOUND,
  refuseCommand,
  requireChangedRows,
} from "./command-outcome";
import { recordContentsChange } from "./command-record";
import { formatRemovalCollision } from "./copy";
import { readFolderPageIds } from "./folder-store";
import { buildRemovalPlan } from "./rules";

import type { JsonBodyObject } from "../../../lib/value-guards";
import type {
  FolderCommandOutcome,
  FolderCommandRefusal,
  FolderCommandScope,
} from "./command-outcome";
import type { FolderNode, RemovalPlan } from "./rules";
import type { PayloadRequest } from "payload";

type RemoveFolderCommand = {
  folderId: string;
  expectedRevision: number;
  expectedConsequenceDigest: string;
};

function serializeCollisions({ collisions }: RemovalPlan) {
  return collisions.map((collision) => ({
    childFolderId: collision.childFolderId,
    childName: collision.childName,
    existingFolderId: collision.existingFolderId,
    existingName: collision.existingName,
  }));
}

export function serializePreview(plan: RemovalPlan): JsonBodyObject {
  return {
    siteId: plan.siteId,
    folder: {
      id: plan.folder.id,
      name: plan.folder.name,
      parentId: plan.folder.parentId,
      revision: plan.folder.revision,
    },
    destination: {
      id: plan.destination.id,
      name: plan.destination.name,
    },
    itemCount: plan.itemCount,
    childFolderCount: plan.childFolderCount,
    collisions: serializeCollisions(plan),
    canRemove: plan.canRemove,
    consequenceDigest: plan.consequenceDigest,
  };
}

export async function planFolderRemoval(
  req: PayloadRequest,
  siteId: string,
  folderId: string,
  folders: readonly FolderNode[],
): Promise<RemovalPlan | null> {
  return buildRemovalPlan({
    siteId,
    folderId,
    folders,
    directPageIds: await readFolderPageIds(req, siteId, folderId),
  });
}

function refuseChangedContents(plan: RemovalPlan): FolderCommandRefusal {
  return refuseCommand(409, {
    code: "consequence_changed",
    error:
      "This folder’s contents changed since you opened this dialog. Review the updated summary before removing it.",
    preview: serializePreview(plan),
  });
}

function refuseCollisions(plan: RemovalPlan): FolderCommandRefusal {
  const [collision] = plan.collisions;

  return refuseCommand(409, {
    code: "remove_collision",
    error: collision
      ? formatRemovalCollision({
          childName: collision.childName,
          existingName: collision.existingName,
          destinationName: plan.destination.name,
        })
      : "A subfolder name conflicts with an existing folder in the destination.",
    collisions: serializeCollisions(plan),
    preview: serializePreview(plan),
  });
}

async function emptyFolder(
  req: PayloadRequest,
  { tenant, siteId }: FolderCommandScope,
  plan: RemovalPlan,
) {
  const contents = {
    tenant,
    site: siteId,
    folderId: plan.folder.id,
    destinationId: plan.destination.id,
  };

  requireChangedRows(
    await moveFolderPages(req, contents),
    plan.itemCount,
    refuseChangedContents(plan),
  );

  requireChangedRows(
    await releaseFolderName(req, contents),
    1,
    refuseChangedContents(plan),
  );

  requireChangedRows(
    await liftSubfolders(req, contents),
    plan.childFolderCount,
    refuseChangedContents(plan),
  );
}

export async function removeFolder(
  req: PayloadRequest,
  scope: FolderCommandScope,
  command: RemoveFolderCommand,
  folders: readonly FolderNode[],
): Promise<FolderCommandOutcome> {
  const { siteId } = scope;
  const plan = await planFolderRemoval(req, siteId, command.folderId, folders);

  if (!plan) {
    return refuseCommand(404, { code: "not_found", error: FOLDER_NOT_FOUND });
  }

  if (
    plan.folder.revision !== command.expectedRevision ||
    plan.consequenceDigest !== command.expectedConsequenceDigest
  ) {
    return refuseChangedContents(plan);
  }

  if (!plan.canRemove) {
    return refuseCollisions(plan);
  }

  await emptyFolder(req, scope, plan);
  await actorDelete(req, { collection: "library-folders", id: plan.folder.id });

  const { consequenceDigest, itemCount, childFolderCount } = plan;

  return await recordContentsChange(req, scope, {
    collection: "library-folders",
    documentId: plan.folder.id,
    consequenceDigest,
    log: {
      action: "remove",
      folderId: plan.folder.id,
      fromParentId: plan.folder.parentId,
      toParentId: plan.destination.id,
      itemCount,
      childFolderCount,
      revision: plan.folder.revision,
    },
    body: {
      action: "remove",
      siteId,
      removedFolderId: plan.folder.id,
      destinationFolderId: plan.destination.id,
      movedItemCount: itemCount,
      liftedFolderCount: childFolderCount,
      consequenceDigest,
    },
  });
}
