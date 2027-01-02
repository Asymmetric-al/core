import { readPruningProtection } from "@asym/api/cms/publish/page-history";
import { z } from "zod";

import { afterPageSave } from "../after-page-save";
import { readEditingActor } from "../access/tenant-context";
import {
  isServicePortRequest,
  markPageConflict,
  markMenuConflict,
  pageNeedsPruning,
  prunePageVersions,
  recordPageCheckpoint,
} from "../ports/service-port";
import { openCoreSession } from "./core-session";
import { isRestoreAsDraft } from "./page-rules";

import type {
  CollectionAfterChangeHook,
  CollectionAfterErrorHook,
} from "payload";

export const checkpointPage: CollectionAfterChangeHook<{
  id: string | number;
}> = async ({ req, doc }) => {
  const actor = readEditingActor(req);

  if (!actor || isServicePortRequest(req)) {
    return doc;
  }

  const pageId = String(doc.id);

  const save = await recordPageCheckpoint(
    req,
    actor,
    pageId,
    isRestoreAsDraft(req),
  );

  if (save.deliberate) {
    afterPageSave(async () => {
      try {
        const scope = { tenantId: actor.tenantId, pageId, siteId: save.site };

        if (!(await pageNeedsPruning(req.payload, scope))) {
          return;
        }

        const session = await openCoreSession(req);

        if (!session) {
          return;
        }

        const protectedVersions = await readPruningProtection(
          session.client,
          scope,
          actor.userId,
        );

        if (
          protectedVersions &&
          (protectedVersions.size === 0 ||
            (await pageNeedsPruning(req.payload, scope, protectedVersions)))
        ) {
          await prunePageVersions(
            req.payload,
            scope,
            protectedVersions,
            actor.userId,
          );
        }
      } catch (error) {
        req.payload.logger.warn(
          { err: error },
          "Page history cleanup deferred until the next save.",
        );
      }
    });
  }

  return doc;
};

const stalePage = z.object({
  data: z.object({
    code: z.literal("stale_document"),
    collection: z.enum(["pages", "navigation"]),
    id: z.guid(),
    savedAt: z.iso.datetime(),
    loadedAt: z.iso.datetime().nullable(),
    acknowledgedAt: z.undefined().optional(),
  }),
});

export const checkpointConflict: CollectionAfterErrorHook = async ({
  error,
  req,
}) => {
  const parsed = stalePage.safeParse(error);

  if (parsed.success) {
    const actor = readEditingActor(req);

    if (actor) {
      const { id, savedAt } = parsed.data.data;

      const mark =
        parsed.data.data.collection === "navigation"
          ? markMenuConflict
          : markPageConflict;

      await mark(req.payload, actor, id, savedAt).catch(() => {
        req.payload.logger.warn("Could not mark the draft for comparison.");
      });
    }
  }
};
