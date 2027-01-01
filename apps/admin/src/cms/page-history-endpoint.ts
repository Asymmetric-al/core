import {
  readPageReleases,
  readMenuReleases,
  readHistoryStaff,
} from "@asym/api/cms/publish/page-history";
import { NotFound } from "payload";
import { z } from "zod";

import {
  actorFindOne,
  actorPreviewMenu,
  actorHistoryVersion,
  requireEditingActor,
} from "./ports/actor-port";
import { historyNameInSentence } from "./page-history-name";
import { readPageHistory, readMenuHistory } from "./ports/service-port";
import { openCoreSession } from "./tenancy/core-session";
import { idOf } from "./tenancy/reference-id";

import type { ActorDocument } from "./ports/actor-port";
import type { Endpoint } from "payload";

type Row = NonNullable<Awaited<ReturnType<typeof readPageHistory>>>[number];

function reason(
  row: Pick<Row, "before_restore" | "takeover" | "conflict" | "restored">,
  name: (id: string) => string,
) {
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

const query = z.object({
  page: z.guid(),
  version: z.guid().optional(),
  before: z
    .string()
    .transform((cursor) => cursor.split(","))
    .pipe(
      z.tuple([
        z.iso
          .datetime({ precision: 3 })
          .refine((date) => !date.startsWith("0000-")),
        z.guid(),
      ]),
    )
    .optional(),
  currentOnly: z.literal("true").optional(),
});

function currentDraft(current: ActorDocument) {
  return Response.json(
    { current },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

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

    if (input.data.currentOnly) {
      return currentDraft(current);
    }

    const scope = { tenantId: actor.tenantId, siteId, pageId };
    const session = await openCoreSession(req);

    const [releases, staff] = await Promise.all([
      session && readPageReleases(session.client, scope).catch(() => null),
      session &&
        readHistoryStaff(session.client, scope.tenantId).catch(() => null),
    ]);

    const rows = await readPageHistory(
      req.payload,
      scope,
      releases?.publishedThrough,
      { version, before: input.data.before },
    );

    if (!rows) {
      throw new NotFound(req.t);
    }

    const name = (id: string) => {
      if (id === actor.userId) {
        return "You";
      }

      return staff ? (staff.get(id) ?? "A former colleague") : "A colleague";
    };

    const entries = rows.map((row) => {
      const { published, live } = releases?.labelsFor(row.id, row.saved) ?? {
        published: false,
        live: false,
      };

      return {
        id: row.id,
        title: row.title ?? "Untitled",
        schema: row.schema,
        summary: row.summary,
        savedAt: row.saved.toISOString(),
        cause: reason(row, name),
        by: row.author ? name(row.author) : null,
        current: Boolean(row.latest),
        published,
        live,
      };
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

    const last = rows.at(-1);

    const before =
      !version && last?.previous
        ? `${last.updated_at.toISOString()},${last.id}`
        : null;

    return Response.json(
      {
        current,
        entries,
        selected,
        before,
        publicationKnown: releases !== null,
      },
      {
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  },
};

const menuQuery = query
  .pick({ version: true, currentOnly: true, before: true })
  .extend({ menu: z.guid() });

export const menuHistoryEndpoint: Endpoint = {
  path: "/web-studio/menu-history",
  method: "get",
  handler: async (req) => {
    const actor = requireEditingActor(req);
    const input = menuQuery.safeParse(req.query);

    if (!input.success) {
      throw new NotFound(req.t);
    }

    const { menu: menuId, version } = input.data;
    const current = await actorPreviewMenu(req, menuId);
    const siteId = idOf(current?.site);

    if (!current || !siteId) {
      throw new NotFound(req.t);
    }

    if (input.data.currentOnly) {
      return currentDraft(current);
    }

    const scope = { tenantId: actor.tenantId, siteId, menuId };
    const session = await openCoreSession(req);

    const [rows, releases, staff] = await Promise.all([
      readMenuHistory(req.payload, scope, {
        version,
        before: input.data.before,
      }),
      session && readMenuReleases(session.client, scope).catch(() => null),
      session &&
        readHistoryStaff(session.client, scope.tenantId).catch(() => null),
    ]);

    const selected = rows?.[0]?.selected ?? null;

    if (!rows || (version && !selected)) {
      throw new NotFound(req.t);
    }

    const name = (id: string) => {
      if (id === actor.userId) {
        return "You";
      }

      return staff ? (staff.get(id) ?? "A former colleague") : "A colleague";
    };

    const entries = rows.map((row) => {
      const savedAt = row.saved.toISOString();

      const labels = releases?.labelsFor(savedAt, row.saved) ?? {
        published: false,
        live: false,
      };

      return {
        id: row.id,
        title: row.title,
        schema: row.schema,
        summary: row.summary,
        savedAt,
        cause: reason(row, name),
        by: row.author ? name(row.author) : null,
        current: current.updatedAt === savedAt,
        ...labels,
      };
    });

    const last = rows.at(-1);

    const before =
      !version && last?.previous
        ? `${last.saved.toISOString()},${last.id}`
        : null;

    const liveSavedAt = releases?.liveSavedAt ?? null;

    const liveBeforeHistory =
      !version &&
      !before &&
      liveSavedAt !== null &&
      entries.every((entry) => Date.parse(entry.savedAt) > liveSavedAt);

    return Response.json(
      {
        current,
        entries,
        selected,
        before,
        publicationKnown: releases !== null,
        liveBeforeHistory,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
};
