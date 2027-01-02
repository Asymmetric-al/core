import { APIError, Locked, NotFound } from "payload";
import { z } from "zod";

import { isObjectValue } from "../../../lib/value-guards";
import { readEditingActor } from "../access/tenant-context";
import {
  checkEditorLease,
  isServicePortRequest,
  lockNewestPageSave,
  lockNewestSave,
  protectPageDraft,
  readEditing,
} from "../ports/service-port";
import { isRestoreAsDraft } from "./page-rules";
import {
  readInstant,
  STALE_DOCUMENT_CODE,
  STALE_DOCUMENT_MESSAGE,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../stale-document";
import { wasPageTreeLocked } from "./page-tree";
import { idOf } from "./reference-id";

import type { JsonBodyValue } from "../../../lib/value-guards";
import type { SaveCheckedCollection, StaleDocument } from "../stale-document";
import type {
  CollectionBeforeChangeHook,
  CollectionBeforeOperationHook,
  PayloadRequest,
} from "payload";

type TenantDocument = {
  id: number | string;
  slug?: JsonBodyValue;
  parentPage?: JsonBodyValue;
};

const LOADED_SAVE_KEY = "webStudioLoadedSave";

const placementField = z.enum(["slug", "parentPage", "family"]);

const loadedSaveSchema = z.object({
  autosave: z.boolean(),
  instant: z.number().nullable(),
  stated: z.boolean(),
  placement: z.array(placementField),
});

type LoadedSave = z.infer<typeof loadedSaveSchema>;

const recordedOperationSchema = z.object({
  operation: z.enum(["update", "restoreVersion"]),
  args: z.object({
    id: z.union([z.string(), z.number()]).optional(),
    autosave: z.boolean().optional().catch(false),
    data: z
      .object({
        updatedAt: z.union([z.string(), z.date()]).nullish().catch(null),
      })
      .optional()
      .catch(undefined),
  }),
});

type BeforeOperationHookArg = Parameters<CollectionBeforeOperationHook>[0];

function isUpdateOperation(
  hook: BeforeOperationHookArg,
): hook is Extract<BeforeOperationHookArg, { operation: "update" }> {
  const op: { operation: string } = hook;

  return op.operation === "update";
}

function suppliedPlacement(hook: BeforeOperationHookArg) {
  if (!isUpdateOperation(hook) || !isObjectValue(hook.args.data)) {
    return [];
  }

  const supplied = new Map(Object.entries(hook.args.data));

  return placementField.options.filter(
    (field) => supplied.get(field) !== undefined,
  );
}

function readLoadedSave(
  req: PayloadRequest,
  args: z.infer<typeof recordedOperationSchema>["args"],
  placement: LoadedSave["placement"],
): LoadedSave {
  const overRest = req.payloadAPI === "REST";

  const stated =
    req.headers.get(WEB_STUDIO_LOADED_AT_HEADER) ??
    (overRest ? (args.data?.updatedAt ?? null) : null);

  return {
    autosave: overRest && args.autosave === true,
    instant: readInstant(stated),
    stated: stated !== null,
    placement,
  };
}

export const recordLoadedSave: CollectionBeforeOperationHook = (hookArg) => {
  const { args, req } = hookArg;
  const recorded = recordedOperationSchema.safeParse(hookArg);

  if (recorded.success) {
    req.context[LOADED_SAVE_KEY] = readLoadedSave(
      req,
      recorded.data.args,
      suppliedPlacement(hookArg),
    );
  }

  return args;
};

async function refuseAnotherEditor(
  req: PayloadRequest,
  document: Parameters<typeof readEditing>[1],
) {
  const committed = await readEditing(req, document);

  if (committed?.state === "another") {
    throw new Locked("Someone else is editing this document.");
  }
}

export function refuseStaleSave(
  collection: SaveCheckedCollection,
): CollectionBeforeChangeHook<TenantDocument> {
  return async ({ data, operation, originalDoc, req }) => {
    const recorded = loadedSaveSchema.safeParse(req.context[LOADED_SAVE_KEY]);

    if (
      operation !== "update" ||
      !originalDoc ||
      !recorded.success ||
      isServicePortRequest(req)
    ) {
      return data;
    }

    const loaded = recorded.data;

    const compareTime = loaded.stated || loaded.autosave;

    if (collection !== "pages" && collection !== "navigation" && !compareTime) {
      return data;
    }

    const id = String(originalDoc.id);

    if (collection === "pages") {
      const current = await lockNewestPageSave(req, id);

      if (current === null) {
        throw new NotFound(req.t);
      }

      const stale: StaleDocument = {
        code: STALE_DOCUMENT_CODE,
        collection,
        id,
        loadedAt:
          loaded.instant === null
            ? null
            : new Date(loaded.instant).toISOString(),
        savedAt: new Date(current.savedAt).toISOString(),
      };

      if (compareTime && current.savedAt !== loaded.instant) {
        throw new APIError(STALE_DOCUMENT_MESSAGE, 409, stale);
      }

      await checkEditorLease(req, { collection, id }, current.savedAt);

      const originalParent =
        idOf(originalDoc.parentPage)?.toLowerCase() ?? null;

      const currentParent = current.parentPage?.toLowerCase() ?? null;
      const renamed = current.slug !== originalDoc.slug;
      const moved = currentParent !== originalParent;

      const overwritesUnseenChange = wasPageTreeLocked(req, id)
        ? (renamed && !loaded.placement.includes("slug")) ||
          (moved && !loaded.placement.includes("parentPage"))
        : (renamed || moved) && loaded.placement.length > 0;

      if (overwritesUnseenChange) {
        throw new APIError(STALE_DOCUMENT_MESSAGE, 409, stale);
      }

      const actor = readEditingActor(req);

      if (actor) {
        await protectPageDraft(req, actor, id, isRestoreAsDraft(req));
      }

      return (renamed || moved) && loaded.placement.length === 0
        ? { ...data, slug: current.slug, parentPage: current.parentPage }
        : data;
    }

    const newest = await lockNewestSave(req, collection, id);

    if (newest === null) {
      throw new NotFound(req.t);
    }

    await (collection === "navigation"
      ? checkEditorLease(req, { collection, id }, newest)
      : refuseAnotherEditor(req, { collection, id }));

    if (!compareTime || newest === loaded.instant) {
      return data;
    }

    const stale: StaleDocument = {
      code: STALE_DOCUMENT_CODE,
      collection,
      id,
      loadedAt:
        loaded.instant === null ? null : new Date(loaded.instant).toISOString(),
      savedAt: new Date(newest).toISOString(),
    };

    throw new APIError(STALE_DOCUMENT_MESSAGE, 409, stale);
  };
}
