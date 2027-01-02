import {
  readHistoryStaff,
  readMenuReleases,
} from "@asym/api/cms/publish/page-history";
import { NotFound } from "payload";
import { z } from "zod";

import { readEditingActor } from "../access/tenant-context";
import { afterPageSave } from "../after-page-save";
import { actorPreviewMenu, requireEditingActor } from "../ports/actor-port";
import {
  isServicePortRequest,
  pruneMenuVersions,
  readMenuHistory,
  recordMenuCheckpoint,
} from "../ports/service-port";
import { WEB_STUDIO_SAVE_KEY_HEADER } from "../save-key";
import { readInstant, WEB_STUDIO_LOADED_AT_HEADER } from "../stale-document";
import { openCoreSession } from "./core-session";
import { idOf } from "./reference-id";

import type {
  CollectionAfterChangeHook,
  CollectionBeforeChangeHook,
  CollectionBeforeOperationHook,
} from "payload";

const restore = z.object({
  id: z.guid(),
  data: z.strictObject({ restoreVersion: z.guid() }),
});

export const prepareMenuRestore: CollectionBeforeOperationHook = async (
  hook,
) => {
  const { args, req } = hook;
  const input: { operation: string } = hook;

  if (
    input.operation !== "update" ||
    !("data" in args) ||
    !Object.hasOwn(args.data ?? {}, "restoreVersion")
  ) {
    return args;
  }

  const parsed = restore.safeParse(args);

  if (
    !parsed.success ||
    !req.headers.has(WEB_STUDIO_SAVE_KEY_HEADER) ||
    readInstant(req.headers.get(WEB_STUDIO_LOADED_AT_HEADER)) === null
  ) {
    throw new NotFound(req.t);
  }

  const {
    id,
    data: { restoreVersion },
  } = parsed.data;

  const actor = requireEditingActor(req);
  const menu = await actorPreviewMenu(req, id);
  const siteId = idOf(menu?.site);

  if (!siteId) {
    throw new NotFound(req.t);
  }

  const rows = await readMenuHistory(
    req.payload,
    { tenantId: actor.tenantId, siteId, menuId: id },
    { version: restoreVersion },
  );

  const selected = rows?.[0]?.selected;

  if (!selected || selected.purpose !== menu?.purpose) {
    throw new NotFound(req.t);
  }

  req.context.restoringMenu = id;

  return { ...args, data: { label: selected.label, items: selected.items } };
};

export const protectMenu: CollectionBeforeChangeHook<{
  id: string | number;
}> = async ({ operation, originalDoc, req, data }) => {
  const actor = readEditingActor(req);

  if (
    operation === "update" &&
    actor &&
    originalDoc &&
    !isServicePortRequest(req)
  ) {
    const id = String(originalDoc.id);
    await recordMenuCheckpoint(
      req,
      actor,
      id,
      req.context.restoringMenu === id ? "before_restore" : "original",
    );
  }

  return data;
};

export const checkpointMenu: CollectionAfterChangeHook<{
  id: string | number;
}> = async ({ req, doc }) => {
  const actor = readEditingActor(req);

  if (!actor || isServicePortRequest(req)) {
    return doc;
  }

  const menuId = String(doc.id);

  const { site: siteId, cleanup } = await recordMenuCheckpoint(
    req,
    actor,
    menuId,
    req.context.restoringMenu === menuId ? "restored" : "saved",
  );

  if (!cleanup) {
    return doc;
  }

  const scope = { tenantId: actor.tenantId, siteId, menuId };
  afterPageSave(async () => {
    try {
      const session = await openCoreSession(req);

      if (!session) {
        return;
      }

      const [releases, staff] = await Promise.all([
        readMenuReleases(session.client, scope),
        readHistoryStaff(session.client, scope.tenantId, actor.userId),
      ]);

      if (releases && staff?.has(actor.userId)) {
        await pruneMenuVersions(
          req.payload,
          scope,
          releases.protectedVersions,
          actor.userId,
        );
      }
    } catch (error) {
      req.payload.logger.warn(
        { err: error },
        "Menu history cleanup deferred until the next save.",
      );
    }
  });

  return doc;
};
