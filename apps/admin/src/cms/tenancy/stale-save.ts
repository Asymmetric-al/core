import { APIError, NotFound } from "payload";
import { z } from "zod";

import { isObjectValue } from "../../../lib/value-guards";
import {
  isServicePortRequest,
  lockNewestPageSave,
  lockNewestSave,
} from "../ports/service-port";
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

const loadedSaveSchema = z.object({
  autosave: z.boolean(),
  instant: z.number().nullable(),
  stated: z.boolean(),
  placementSupplied: z.boolean(),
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

function hasSuppliedPlacement(hook: BeforeOperationHookArg): boolean {
  if (!isUpdateOperation(hook) || !isObjectValue(hook.args.data)) {
    return false;
  }

  return Object.entries(hook.args.data).some(
    ([key, value]) =>
      (key === "slug" || key === "parentPage" || key === "family") &&
      value !== undefined,
  );
}

function readLoadedSave(
  req: PayloadRequest,
  args: z.infer<typeof recordedOperationSchema>["args"],
  placementSupplied: boolean,
): LoadedSave {
  const overRest = req.payloadAPI === "REST";

  const stated =
    req.headers.get(WEB_STUDIO_LOADED_AT_HEADER) ??
    (overRest ? (args.data?.updatedAt ?? null) : null);

  return {
    autosave: overRest && args.autosave === true,
    instant: readInstant(stated),
    stated: stated !== null,
    placementSupplied,
  };
}

export const recordLoadedSave: CollectionBeforeOperationHook = (hookArg) => {
  const { args, req } = hookArg;
  const recorded = recordedOperationSchema.safeParse(hookArg);

  if (recorded.success) {
    req.context[LOADED_SAVE_KEY] = readLoadedSave(
      req,
      recorded.data.args,
      hasSuppliedPlacement(hookArg),
    );
  }

  return args;
};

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

    if (collection !== "pages" && !compareTime) {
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

      const originalParent =
        idOf(originalDoc.parentPage)?.toLowerCase() ?? null;

      const currentParent = current.parentPage?.toLowerCase() ?? null;

      const placementChanged =
        current.slug !== originalDoc.slug || currentParent !== originalParent;

      if (placementChanged && !wasPageTreeLocked(req, id)) {
        if (loaded.placementSupplied) {
          throw new APIError(STALE_DOCUMENT_MESSAGE, 409, stale);
        }

        return {
          ...data,
          slug: current.slug,
          parentPage: current.parentPage,
        };
      }

      return data;
    }

    const newest = await lockNewestSave(req, collection, id);

    if (newest === null) {
      throw new NotFound(req.t);
    }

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
