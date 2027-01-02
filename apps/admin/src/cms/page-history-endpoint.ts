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
import {
  readPageHistory,
  readPageHistoryKeys,
  readMenuHistory,
} from "./ports/service-port";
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

    const selection = { version, before: input.data.before };

    const keys =
      session && (await readPageHistoryKeys(req.payload, scope, selection));

    const [details, staff] = await Promise.all([
      session &&
        readPageReleases(session.client, scope, keys).catch(() => null),
      session &&
        readHistoryStaff(session.client, scope.tenantId).catch(() => null),
    ]);

    const rows = await readPageHistory(
      req.payload,
      scope,
      details?.publishedThrough,
      selection,
    );

    if (!rows) {
      throw new NotFound(req.t);
    }

    const releases =
      keys && rows.some((row) => !keys.includes(row.id)) ? null : details;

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

    const [rows, staff] = await Promise.all([
      readMenuHistory(req.payload, scope, {
        version,
        before: input.data.before,
      }),
      session &&
        readHistoryStaff(session.client, scope.tenantId).catch(() => null),
    ]);

    const selected = rows?.[0]?.selected ?? null;

    if (!rows || (version && !selected)) {
      throw new NotFound(req.t);
    }

    const releases =
      session &&
      (await readMenuReleases(
        session.client,
        scope,
        rows.map((row) => row.saved.toISOString()),
      ).catch(() => null));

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
