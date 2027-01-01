import { createHash, randomUUID } from "node:crypto";

import {
  APIError,
  Forbidden,
  NotFound,
  commitTransaction,
  initTransaction,
  killTransaction,
} from "payload";
import { z } from "zod";

import { isString } from "../../../lib/value-guards";
import { outsideWebsite } from "../access/tenant-context";
import {
  actorCreate,
  actorFind,
  actorFindOne,
  actorUpdate,
  requireEditingActor,
} from "../ports/actor-port";
import {
  insertFolderAudit,
  insertFolderReceipt,
  lockFolderReceipt,
  lockFolderTree,
} from "../ports/service-port";
import {
  FOLDER_NOT_FOUND,
  FolderWriteConflictError,
  SITE_NOT_FOUND,
  refuseCommand,
} from "./command-outcome";
import { withFolderCommandContext } from "./command-token";
import {
  MAX_SITE_FOLDERS,
  readPageFolders,
  readSiteFolders,
  readSitePages,
} from "./folder-store";
import { moveItems } from "./move-items";
import {
  planFolderRemoval,
  removeFolder,
  serializePreview,
} from "./remove-folder";
import {
  MAX_BULK_MOVE_ITEMS,
  MAX_FOLDER_DEPTH,
  canPlaceFolderUnder,
  findSiblingCollision,
  validateFolderName,
} from "./rules";

import type { JsonBodyValue } from "../../../lib/value-guards";
import type { CmsActor } from "../access/tenant-context";
import type {
  FolderActionLog,
  FolderCommandOutcome,
  FolderCommandResult,
  FolderCommandScope,
} from "./command-outcome";
import type { PayloadRequest } from "payload";

const HEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuid = z
  .string()
  .regex(HEX_UUID)
  .transform((value) => value.toLowerCase());

const positiveInteger = z.number().int().min(1);

const moveItemInputSchema = z
  .object({
    pageId: uuid,
    expectedFolderId: uuid.nullable(),
  })
  .strict();

export const folderCommandSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("create"),
      siteId: uuid,
      requestKey: uuid,
      expectedGeneration: uuid,
      name: z.string(),
      parentId: uuid.nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("rename"),
      siteId: uuid,
      requestKey: uuid,
      expectedGeneration: uuid,
      folderId: uuid,
      name: z.string(),
      expectedRevision: positiveInteger,
    })
    .strict(),
  z
    .object({
      action: z.literal("moveFolder"),
      siteId: uuid,
      requestKey: uuid,
      expectedGeneration: uuid,
      folderId: uuid,
      targetParentId: uuid.nullable(),
      expectedRevision: positiveInteger,
    })
    .strict(),
  z
    .object({
      action: z.literal("moveItems"),
      siteId: uuid,
      requestKey: uuid,
      expectedGeneration: uuid,
      targetFolderId: uuid.nullable(),
      items: z.array(moveItemInputSchema).min(1).max(MAX_BULK_MOVE_ITEMS),
    })
    .strict(),
  z
    .object({
      action: z.literal("previewRemove"),
      siteId: uuid,
      folderId: uuid,
    })
    .strict(),
  z
    .object({
      action: z.literal("remove"),
      siteId: uuid,
      requestKey: uuid,
      expectedGeneration: uuid,
      folderId: uuid,
      expectedRevision: positiveInteger,
      expectedConsequenceDigest: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict(),
]);

export type FolderCommandInput = z.infer<typeof folderCommandSchema>;

const createReceiptResultSchema = z.object({
  action: z.literal("create"),
  siteId: uuid,
  folderId: uuid,
  parentId: uuid.nullable(),
  revision: positiveInteger,
});

const renameReceiptResultSchema = z.object({
  action: z.literal("rename"),
  siteId: uuid,
  folderId: uuid,
  parentId: uuid.nullable(),
  revision: positiveInteger,
});

const moveFolderReceiptResultSchema = z.object({
  action: z.literal("moveFolder"),
  siteId: uuid,
  folderId: uuid,
  fromParentId: uuid.nullable(),
  toParentId: uuid.nullable(),
  revision: positiveInteger,
});

const moveItemsReceiptResultSchema = z.object({
  action: z.literal("moveItems"),
  siteId: uuid,
  targetFolderId: uuid.nullable(),
  movedCount: z.number().int().min(0),
  pageIds: z.array(uuid),
});

const removeReceiptResultSchema = z.object({
  action: z.literal("remove"),
  siteId: uuid,
  removedFolderId: uuid,
  destinationFolderId: uuid.nullable(),
  movedItemCount: z.number().int().min(0),
  liftedFolderCount: z.number().int().min(0),
  consequenceDigest: z.string(),
});

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function verifySiteOwnership(
  req: PayloadRequest,
  siteId: string,
): Promise<boolean> {
  const found = await actorFindOne(req, {
    collection: "site-presentations",
    where: { id: { equals: siteId } },
  });

  return found !== null;
}

function commandDigest(command: FolderCommandInput): string {
  switch (command.action) {
    case "create": {
      const checked = validateFolderName(command.name);

      return sha256(
        JSON.stringify({
          action: command.action,
          expectedGeneration: command.expectedGeneration,
          siteId: command.siteId,
          parentId: command.parentId,
          name: checked.ok ? checked.displayName : command.name,
        }),
      );
    }

    case "rename": {
      const checked = validateFolderName(command.name);

      return sha256(
        JSON.stringify({
          action: command.action,
          expectedGeneration: command.expectedGeneration,
          siteId: command.siteId,
          folderId: command.folderId,
          expectedRevision: command.expectedRevision,
          name: checked.ok ? checked.displayName : command.name,
        }),
      );
    }

    case "moveFolder": {
      return sha256(
        JSON.stringify({
          action: command.action,
          expectedGeneration: command.expectedGeneration,
          siteId: command.siteId,
          folderId: command.folderId,
          targetParentId: command.targetParentId,
          expectedRevision: command.expectedRevision,
        }),
      );
    }

    case "moveItems": {
      return sha256(
        JSON.stringify({
          action: command.action,
          expectedGeneration: command.expectedGeneration,
          siteId: command.siteId,
          targetFolderId: command.targetFolderId,
          items: command.items,
        }),
      );
    }

    case "remove": {
      return sha256(
        JSON.stringify({
          action: command.action,
          expectedGeneration: command.expectedGeneration,
          siteId: command.siteId,
          folderId: command.folderId,
          expectedRevision: command.expectedRevision,
          expectedConsequenceDigest: command.expectedConsequenceDigest,
        }),
      );
    }

    case "previewRemove": {
      return sha256(JSON.stringify(command));
    }

    default: {
      const unreachable: never = command;

      return sha256(JSON.stringify(unreachable));
    }
  }
}

function replayFolderReceipt(
  command: Exclude<FolderCommandInput, { action: "previewRemove" }>,
  rawResult: JsonBodyValue,
): FolderCommandResult | null {
  switch (command.action) {
    case "create": {
      const parsed = createReceiptResultSchema.safeParse(rawResult);
      const checked = validateFolderName(command.name);

      if (!parsed.success || !checked.ok) {
        return null;
      }

      return {
        status: 201,
        body: {
          action: "create",
          folder: {
            id: parsed.data.folderId,
            siteId: parsed.data.siteId,
            name: checked.displayName,
            parentId: parsed.data.parentId,
            revision: parsed.data.revision,
          },
        },
      };
    }

    case "rename": {
      const parsed = renameReceiptResultSchema.safeParse(rawResult);
      const checked = validateFolderName(command.name);

      if (!parsed.success || !checked.ok) {
        return null;
      }

      return {
        status: 200,
        body: {
          action: "rename",
          folder: {
            id: parsed.data.folderId,
            siteId: parsed.data.siteId,
            name: checked.displayName,
            parentId: parsed.data.parentId,
            revision: parsed.data.revision,
          },
        },
      };
    }

    case "moveFolder": {
      const parsed = moveFolderReceiptResultSchema.safeParse(rawResult);

      if (!parsed.success) {
        return null;
      }

      return {
        status: 200,
        body: {
          action: "moveFolder",
          folder: {
            id: parsed.data.folderId,
            siteId: parsed.data.siteId,
            parentId: parsed.data.toParentId,
            revision: parsed.data.revision,
          },
        },
      };
    }

    case "moveItems": {
      const parsed = moveItemsReceiptResultSchema.safeParse(rawResult);

      if (!parsed.success) {
        return null;
      }

      return {
        status: 200,
        body: {
          action: "moveItems",
          siteId: parsed.data.siteId,
          targetFolderId: parsed.data.targetFolderId,
          movedCount: parsed.data.movedCount,
          pageIds: parsed.data.pageIds,
        },
      };
    }

    case "remove": {
      const parsed = removeReceiptResultSchema.safeParse(rawResult);

      if (!parsed.success) {
        return null;
      }

      return {
        status: 200,
        body: {
          action: "remove",
          siteId: parsed.data.siteId,
          removedFolderId: parsed.data.removedFolderId,
          destinationFolderId: parsed.data.destinationFolderId,
          movedItemCount: parsed.data.movedItemCount,
          liftedFolderCount: parsed.data.liftedFolderCount,
          consequenceDigest: parsed.data.consequenceDigest,
        },
      };
    }

    default: {
      const unreachable: never = command;

      return unreachable;
    }
  }
}

function logFolderAction(
  req: PayloadRequest,
  actor: CmsActor,
  details: FolderActionLog,
) {
  req.payload.logger.info({
    event: "cms.library_folders.command",
    tenantId: actor.tenantId,
    userId: actor.userId,
    ...details,
  });
}

const treeTooLarge = refuseCommand(409, {
  code: "folder_limit",
  error:
    "This website has too many folders to show them all. Ask support for help.",
});

export async function readFoldersState(
  req: PayloadRequest,
  input: {
    siteId?: string | null;
    pageIds?: readonly string[];
  },
): Promise<FolderCommandResult> {
  const actor = requireEditingActor(req);

  const pageIds = new Set<string>();

  for (const rawId of input.pageIds ?? []) {
    const id = rawId.toLowerCase();

    if (HEX_UUID.test(id)) {
      pageIds.add(id);
    }

    if (pageIds.size > MAX_BULK_MOVE_ITEMS) {
      return {
        status: 400,
        body: {
          code: "too_many_pages",
          error: `Ask for up to ${MAX_BULK_MOVE_ITEMS} pages at a time.`,
        },
      };
    }
  }

  const sites = await actorFind(req, {
    collection: "site-presentations",
  });

  const availableSites = sites.filter(
    (site) => !outsideWebsite(actor, site.id.toLowerCase()),
  );

  const sortedSites = availableSites.sort(
    (left, right) =>
      (isString(left.createdAt) ? left.createdAt : "").localeCompare(
        isString(right.createdAt) ? right.createdAt : "",
      ) || left.id.localeCompare(right.id),
  );

  let siteId: string | null = null;

  if (input.siteId) {
    const requested = input.siteId.toLowerCase();

    if (!sortedSites.some((site) => site.id.toLowerCase() === requested)) {
      return {
        status: 404,
        body: { code: "not_found", error: SITE_NOT_FOUND },
      };
    }

    siteId = requested;
  } else {
    siteId = sortedSites[0]?.id.toLowerCase() ?? null;
  }

  if (!siteId) {
    return {
      status: 200,
      body: {
        siteId: null,
        generation: null,
        folders: [],
        placements: {},
      },
    };
  }

  const normalizedPageIds = [...pageIds];

  const ownsTx = await initTransaction(req);

  try {
    const generation = await lockFolderTree(
      req,
      { tenant: actor.tenantId.toLowerCase(), site: siteId },
      "read",
    );

    return await withFolderCommandContext(req, actor, async () => {
      const folders = await readSiteFolders(req, siteId);

      if (!folders) {
        return treeTooLarge.response;
      }

      const pages = await readSitePages(req, siteId, normalizedPageIds);

      const folderByPage = await readPageFolders(
        req,
        siteId,
        normalizedPageIds,
      );

      const placements: Record<string, string | null> = {};

      for (const [pageId, { ordinary }] of pages) {
        if (ordinary) {
          placements[pageId] = folderByPage.get(pageId) ?? null;
        }
      }

      return {
        status: 200,
        body: {
          siteId,
          generation,
          folders: folders.map((folder) => ({
            id: folder.id,
            name: folder.name,
            parentId: folder.parentId,
            revision: folder.revision,
          })),
          placements,
        },
      };
    });
  } finally {
    if (ownsTx) {
      await killTransaction(req);
    }
  }
}

async function runFolderCommand(
  req: PayloadRequest,
  command: FolderCommandInput,
): Promise<FolderCommandResult> {
  const actor = requireEditingActor(req);
  const tenant = actor.tenantId.toLowerCase();
  const siteId = command.siteId.toLowerCase();
  const ownsTx = await initTransaction(req);

  const abort = async (result: FolderCommandResult) => {
    if (ownsTx) {
      await killTransaction(req);
    }

    return result;
  };

  try {
    const ownsSite = await verifySiteOwnership(req, siteId);

    if (!ownsSite) {
      return await abort({
        status: 404,
        body: { code: "not_found", error: SITE_NOT_FOUND },
      });
    }

    if (command.action === "previewRemove") {
      const generation = await lockFolderTree(
        req,
        { tenant, site: siteId },
        "read",
      );

      const folders = await withFolderCommandContext(req, actor, () =>
        readSiteFolders(req, siteId),
      );

      if (!folders) {
        return await abort(treeTooLarge.response);
      }

      const preview = await withFolderCommandContext(req, actor, () =>
        planFolderRemoval(req, siteId, command.folderId, folders),
      );

      if (!preview) {
        return await abort({
          status: 404,
          body: { code: "not_found", error: FOLDER_NOT_FOUND },
        });
      }

      return await abort({
        status: 200,
        body: {
          action: "previewRemove",
          ...serializePreview(preview, generation),
        },
      });
    }

    const digest = commandDigest(command);

    const existingReceipt = await lockFolderReceipt(req, {
      tenant,
      key: command.requestKey,
    });

    if (existingReceipt === "busy") {
      return await abort({
        status: 503,
        body: {
          code: "save_in_progress",
          error: "This change is still being saved. Try again in a moment.",
        },
      });
    }

    if (existingReceipt !== null) {
      if (
        existingReceipt.actor !== actor.userId ||
        existingReceipt.digest !== digest
      ) {
        return await abort({
          status: 409,
          body: {
            code: "save_key_used",
            error: "That request key was already used for a different change.",
          },
        });
      }

      const replayed = replayFolderReceipt(command, existingReceipt.result);

      if (!replayed) {
        return await abort({
          status: 409,
          body: {
            code: "save_key_used",
            error: "That request key was already used for a different change.",
          },
        });
      }

      return await abort(replayed);
    }

    const generation = await lockFolderTree(req, { tenant, site: siteId });

    if (
      command.action !== "remove" &&
      command.expectedGeneration !== generation
    ) {
      return await abort({
        status: 409,
        body: {
          code: "stale_state",
          error:
            "Folders changed since you opened this list. Refresh and check your choices.",
        },
      });
    }

    const outcome = await withFolderCommandContext(
      req,
      actor,
      async (): Promise<FolderCommandOutcome> => {
        const folders = await readSiteFolders(req, siteId);

        if (!folders) {
          return treeTooLarge;
        }

        const now = new Date().toISOString();

        const scope: FolderCommandScope = {
          generation,
          tenant,
          siteId,
          actorId: actor.userId,
          requestKey: command.requestKey,
          digest,
          savedAt: now,
        };

        switch (command.action) {
          case "create": {
            const nameCheck = validateFolderName(command.name);

            if (!nameCheck.ok) {
              return {
                commit: false,
                response: {
                  status: 400,
                  body: { code: "invalid_name", error: nameCheck.error },
                },
              };
            }

            const placementCheck = canPlaceFolderUnder(
              null,
              command.parentId,
              folders,
            );

            if (!placementCheck.ok) {
              if (placementCheck.code === "not_found") {
                return {
                  commit: false,
                  response: {
                    status: 404,
                    body: { code: "not_found", error: FOLDER_NOT_FOUND },
                  },
                };
              }

              return {
                commit: false,
                response: {
                  status: 400,
                  body: {
                    code: placementCheck.code,
                    error: `Folders can be at most ${MAX_FOLDER_DEPTH} levels deep.`,
                  },
                },
              };
            }

            const collision = findSiblingCollision(
              folders,
              command.parentId,
              nameCheck.normalizedName,
            );

            if (collision) {
              return {
                commit: false,
                response: {
                  status: 409,
                  body: {
                    code: "duplicate_name",
                    error: `A folder named “${collision.name}” already exists here. Choose another name or parent.`,
                    conflictingName: collision.name,
                  },
                },
              };
            }

            if (folders.length >= MAX_SITE_FOLDERS) {
              return refuseCommand(409, {
                code: "folder_limit",
                error:
                  "This website has reached its folder limit. Remove a folder before creating another.",
              });
            }

            const created = await actorCreate(req, {
              collection: "library-folders",
              data: {
                tenant,
                site: siteId,
                locale: "en",
                name: nameCheck.displayName,
                normalizedName: nameCheck.normalizedName,
                parent: command.parentId,
                revision: 1,
              },
            });

            const folderId = created.id.toLowerCase();

            await insertFolderAudit(req, {
              tenant,
              site: siteId,
              actor: actor.userId,
              commandKey: command.requestKey,
              action: "create",
              folderId,
              fromParentId: null,
              toParentId: command.parentId,
              itemCount: 0,
              childFolderCount: 0,
              consequenceDigest: null,
              revision: 1,
            });

            await insertFolderReceipt(req, {
              tenant,
              key: command.requestKey,
              actor: actor.userId,
              operation: "create",
              collection: "library-folders",
              documentId: folderId,
              digest,
              savedAt: now,
              result: {
                action: "create",
                siteId,
                folderId,
                parentId: command.parentId,
                revision: 1,
              },
            });

            return {
              commit: true,
              response: {
                status: 201,
                body: {
                  action: "create",
                  folder: {
                    id: folderId,
                    siteId,
                    name: nameCheck.displayName,
                    parentId: command.parentId,
                    revision: 1,
                  },
                },
              },
              log: {
                action: "create",
                siteId,
                folderId,
                fromParentId: null,
                toParentId: command.parentId,
                itemCount: 0,
                childFolderCount: 0,
                revision: 1,
              },
            };
          }

          case "rename": {
            const nameCheck = validateFolderName(command.name);

            if (!nameCheck.ok) {
              return {
                commit: false,
                response: {
                  status: 400,
                  body: { code: "invalid_name", error: nameCheck.error },
                },
              };
            }

            const target = folders.find(
              (folder) => folder.id === command.folderId,
            );

            if (!target) {
              return {
                commit: false,
                response: {
                  status: 404,
                  body: { code: "not_found", error: FOLDER_NOT_FOUND },
                },
              };
            }

            if (target.revision !== command.expectedRevision) {
              return {
                commit: false,
                response: {
                  status: 409,
                  body: {
                    code: "stale_state",
                    error:
                      "This folder changed since you opened it. Refresh to see the latest version.",
                    currentRevision: target.revision,
                  },
                },
              };
            }

            const collision = findSiblingCollision(
              folders,
              target.parentId,
              nameCheck.normalizedName,
              target.id,
            );

            if (collision) {
              return {
                commit: false,
                response: {
                  status: 409,
                  body: {
                    code: "duplicate_name",
                    error: `A folder named “${collision.name}” already exists here. Choose another name.`,
                    conflictingName: collision.name,
                  },
                },
              };
            }

            const nextRevision = target.revision + 1;

            await actorUpdate(req, {
              collection: "library-folders",
              id: target.id,
              data: {
                name: nameCheck.displayName,
                normalizedName: nameCheck.normalizedName,
                revision: nextRevision,
              },
            });

            await insertFolderAudit(req, {
              tenant,
              site: siteId,
              actor: actor.userId,
              commandKey: command.requestKey,
              action: "rename",
              folderId: target.id,
              fromParentId: target.parentId,
              toParentId: target.parentId,
              itemCount: 0,
              childFolderCount: 0,
              consequenceDigest: null,
              revision: nextRevision,
            });

            await insertFolderReceipt(req, {
              tenant,
              key: command.requestKey,
              actor: actor.userId,
              operation: "update",
              collection: "library-folders",
              documentId: target.id,
              digest,
              savedAt: now,
              result: {
                action: "rename",
                siteId,
                folderId: target.id,
                parentId: target.parentId,
                revision: nextRevision,
              },
            });

            return {
              commit: true,
              response: {
                status: 200,
                body: {
                  action: "rename",
                  folder: {
                    id: target.id,
                    siteId,
                    name: nameCheck.displayName,
                    parentId: target.parentId,
                    revision: nextRevision,
                  },
                },
              },
              log: {
                action: "rename",
                siteId,
                folderId: target.id,
                fromParentId: target.parentId,
                toParentId: target.parentId,
                itemCount: 0,
                childFolderCount: 0,
                revision: nextRevision,
              },
            };
          }

          case "moveFolder": {
            const target = folders.find(
              (folder) => folder.id === command.folderId,
            );

            if (!target) {
              return {
                commit: false,
                response: {
                  status: 404,
                  body: { code: "not_found", error: FOLDER_NOT_FOUND },
                },
              };
            }

            if (target.revision !== command.expectedRevision) {
              return {
                commit: false,
                response: {
                  status: 409,
                  body: {
                    code: "stale_state",
                    error:
                      "This folder changed since you opened it. Refresh to see the latest version.",
                    currentRevision: target.revision,
                  },
                },
              };
            }

            const placementCheck = canPlaceFolderUnder(
              target.id,
              command.targetParentId,
              folders,
            );

            if (!placementCheck.ok) {
              if (placementCheck.code === "not_found") {
                return {
                  commit: false,
                  response: {
                    status: 404,
                    body: { code: "not_found", error: FOLDER_NOT_FOUND },
                  },
                };
              }

              if (placementCheck.code === "cycle") {
                return {
                  commit: false,
                  response: {
                    status: 400,
                    body: {
                      code: "cycle",
                      error:
                        "A folder can’t be moved inside itself or one of its subfolders.",
                    },
                  },
                };
              }

              return {
                commit: false,
                response: {
                  status: 400,
                  body: {
                    code: "max_depth",
                    error: `This move would exceed the ${MAX_FOLDER_DEPTH}-level folder limit.`,
                  },
                },
              };
            }

            const collision = findSiblingCollision(
              folders,
              command.targetParentId,
              target.normalizedName,
              target.id,
            );

            if (collision) {
              return {
                commit: false,
                response: {
                  status: 409,
                  body: {
                    code: "duplicate_name",
                    error: `A folder named “${collision.name}” already exists in the destination. Rename one of them or choose another parent.`,
                    conflictingName: collision.name,
                  },
                },
              };
            }

            const nextRevision = target.revision + 1;

            await actorUpdate(req, {
              collection: "library-folders",
              id: target.id,
              data: {
                parent: command.targetParentId,
                revision: nextRevision,
              },
            });

            await insertFolderAudit(req, {
              tenant,
              site: siteId,
              actor: actor.userId,
              commandKey: command.requestKey,
              action: "move_folder",
              folderId: target.id,
              fromParentId: target.parentId,
              toParentId: command.targetParentId,
              itemCount: 0,
              childFolderCount: 0,
              consequenceDigest: null,
              revision: nextRevision,
            });

            await insertFolderReceipt(req, {
              tenant,
              key: command.requestKey,
              actor: actor.userId,
              operation: "update",
              collection: "library-folders",
              documentId: target.id,
              digest,
              savedAt: now,
              result: {
                action: "moveFolder",
                siteId,
                folderId: target.id,
                fromParentId: target.parentId,
                toParentId: command.targetParentId,
                revision: nextRevision,
              },
            });

            return {
              commit: true,
              response: {
                status: 200,
                body: {
                  action: "moveFolder",
                  folder: {
                    id: target.id,
                    siteId,
                    parentId: command.targetParentId,
                    revision: nextRevision,
                  },
                },
              },
              log: {
                action: "move_folder",
                siteId,
                folderId: target.id,
                fromParentId: target.parentId,
                toParentId: command.targetParentId,
                itemCount: 0,
                childFolderCount: 0,
                revision: nextRevision,
              },
            };
          }

          case "moveItems": {
            return await moveItems(req, scope, command, folders);
          }

          case "remove": {
            return await removeFolder(req, scope, command, folders);
          }

          default: {
            const unreachable: never = command;

            throw new Error(
              `Unexpected folder command: ${String(unreachable)}`,
            );
          }
        }
      },
    );

    if (!outcome.commit) {
      return await abort(outcome.response);
    }

    if (ownsTx) {
      await commitTransaction(req);
    }

    logFolderAction(req, actor, outcome.log);

    return outcome.response;
  } catch (error) {
    if (ownsTx) {
      await killTransaction(req);
    }

    throw error;
  }
}

export async function executeFolderCommand(
  req: PayloadRequest,
  command: FolderCommandInput,
): Promise<FolderCommandResult> {
  const partOfAnotherSave = Boolean(req.transactionID);

  try {
    return await runFolderCommand(req, command);
  } catch (error) {
    const changedMeanwhile =
      error instanceof FolderWriteConflictError ||
      error instanceof Forbidden ||
      error instanceof NotFound;

    if (partOfAnotherSave || !changedMeanwhile) {
      throw error;
    }
  }

  try {
    return await runFolderCommand(req, command);
  } catch (error) {
    if (error instanceof FolderWriteConflictError) {
      return error.response;
    }

    throw error;
  }
}

export async function placeCreatedPageInFolder(
  req: PayloadRequest,
  input: {
    siteId: string;
    pageId: string;
    folderId: string;
    expectedGeneration?: string;
    commandKey?: string | null;
  },
): Promise<void> {
  const actor = requireEditingActor(req);
  const tenant = actor.tenantId.toLowerCase();
  const siteId = input.siteId.toLowerCase();
  const folderId = input.folderId.toLowerCase();
  const pageId = input.pageId.toLowerCase();

  const generation = await lockFolderTree(req, { tenant, site: siteId });

  if (
    input.expectedGeneration !== undefined &&
    input.expectedGeneration !== generation
  ) {
    throw new FolderWriteConflictError(
      refuseCommand(409, {
        code: "folder_generation_changed",
        error: "Folders changed. Check where this draft will go and try again.",
      }),
    );
  }

  await withFolderCommandContext(req, actor, async () => {
    const folder = await actorFindOne(req, {
      collection: "library-folders",
      where: {
        and: [
          { id: { equals: folderId } },
          { site: { equals: siteId } },
          { locale: { equals: "en" } },
        ],
      },
    });

    if (!folder) {
      throw new APIError(FOLDER_NOT_FOUND, 404);
    }

    await actorCreate(req, {
      collection: "library-placements",
      data: {
        tenant,
        site: siteId,
        locale: "en",
        page: pageId,
        folder: folderId,
      },
    });

    await insertFolderAudit(req, {
      tenant,
      site: siteId,
      actor: actor.userId,
      commandKey:
        input.commandKey && HEX_UUID.test(input.commandKey)
          ? input.commandKey.toLowerCase()
          : randomUUID(),
      action: "move_items",
      folderId,
      fromParentId: null,
      toParentId: folderId,
      itemCount: 1,
      childFolderCount: 0,
      consequenceDigest: null,
      revision: null,
    });
  });
}
