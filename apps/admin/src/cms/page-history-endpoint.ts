import {
  readPageReleases,
  readHistoryStaff,
} from "@asym/api/cms/publish/page-history";
import { NotFound } from "payload";
import { z } from "zod";

import {
  actorFindOne,
  actorHistoryVersion,
  requireEditingActor,
} from "./ports/actor-port";
import { historyNameInSentence } from "./page-history-name";
import { readPageHistory } from "./ports/service-port";
import { openCoreSession } from "./tenancy/core-session";
import { idOf } from "./tenancy/reference-id";

import type { Endpoint } from "payload";

type Row = NonNullable<Awaited<ReturnType<typeof readPageHistory>>>[number];

function reason(row: Row, name: (id: string) => string) {
  if (row.before_restore) {
    return "Before an older version was restored";
  }

  if (row.takeover) {
    return `Before ${historyNameInSentence(name(row.takeover))} took over`;
  }

  if (row.conflict) {
    return "Saved during a conflict";
  }

  return row.restored ? "Restored as a draft" : "Saved";
}

const query = z.object({ page: z.guid(), version: z.guid().optional() });

export const pageHistoryEndpoint: Endpoint = {
  path: "/web-studio/page-history",
  method: "get",
  handler: async (req) => {
    const actor = requireEditingActor(req);
    const input = query.safeParse(req.query);

    if (!input.success) {
      throw new NotFound(req.t);
    }

    const { page: pageId, version } = input.data;

    const current = await actorFindOne(req, {
      collection: "pages",
      draft: true,
      depth: 0,
      where: { id: { equals: pageId } },
    });

    const siteId = idOf(current?.site);

    if (!current || !siteId) {
      throw new NotFound(req.t);
    }

    const scope = { tenantId: actor.tenantId, siteId, pageId };
    const session = await openCoreSession(req);

    const [rows, releases, staff] = await Promise.all([
      readPageHistory(req.payload, scope),
      session && readPageReleases(session.client, scope).catch(() => null),
      session &&
        readHistoryStaff(session.client, scope.tenantId).catch(() => null),
    ]);

    if (!rows) {
      throw new NotFound(req.t);
    }

    const name = (id: string) => {
      if (id === actor.userId) {
        return "You";
      }

      return staff ? (staff.get(id) ?? "A former colleague") : "A colleague";
    };

    const entries = rows.flatMap((row) => {
      const { published, live } = releases?.labelsFor(row.id, row.saved) ?? {
        published: false,
        live: false,
      };

      if (row.autosave && !row.conflict && !published) {
        return [];
      }

      return [
        {
          id: row.id,
          title: row.title ?? "Untitled",
          savedAt: row.saved.toISOString(),
          cause: reason(row, name),
          by: row.author ? name(row.author) : null,
          current: Boolean(row.latest),
          published,
          live,
        },
      ];
    });

    if (version && !entries.some((row) => row.id === version)) {
      throw new NotFound(req.t);
    }

    const selected = version
      ? await actorHistoryVersion(req, pageId, siteId, version)
      : null;

    if (version && !selected) {
      throw new NotFound(req.t);
    }

    return Response.json(
      { current, entries, selected, publicationKnown: releases !== null },
      {
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  },
};
