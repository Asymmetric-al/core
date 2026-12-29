import { APIError, NotFound } from "payload";
import { z } from "zod";

import { isServicePortRequest, lockNewestSave } from "../ports/service-port";
import {
  readInstant,
  STALE_DOCUMENT_CODE,
  STALE_DOCUMENT_MESSAGE,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../stale-document";

import type { SaveCheckedCollection, StaleDocument } from "../stale-document";
import type {
  CollectionBeforeChangeHook,
  CollectionBeforeOperationHook,
  PayloadRequest,
} from "payload";

type TenantDocument = { id: number | string };

const LOADED_SAVE_KEY = "webStudioLoadedSave";

const loadedSaveSchema = z.object({
  autosave: z.boolean(),
  instant: z.number().nullable(),
  stated: z.boolean(),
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

function readLoadedSave(
  req: PayloadRequest,
  args: z.infer<typeof recordedOperationSchema>["args"],
): LoadedSave {
  const overRest = req.payloadAPI === "REST";

  const stated =
    req.headers.get(WEB_STUDIO_LOADED_AT_HEADER) ??
    (overRest ? (args.data?.updatedAt ?? null) : null);

  return {
    autosave: overRest && args.autosave === true,
    instant: readInstant(stated),
    stated: stated !== null,
  };
}

export const recordLoadedSave: CollectionBeforeOperationHook = (hookArg) => {
  const { args, req } = hookArg;
  const recorded = recordedOperationSchema.safeParse(hookArg);

  if (recorded.success) {
    req.context[LOADED_SAVE_KEY] = readLoadedSave(req, recorded.data.args);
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
