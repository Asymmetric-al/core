import type { JsonBodyObject } from "../../lib/value-guards";
import { readLiveMenuPlacements } from "@asym/api/cms/publish/reads";
import type { MenuPlace } from "@asym/api/cms/publish/reads";
import { z } from "zod";

import { outsideWebsite } from "./access/tenant-context";
import { webStudioRefusalResponse } from "./auth/web-studio-refusal";
import { actorFind, requireEditingActor } from "./ports/actor-port";
import { readSavedMenu } from "./preview/saved-menu";
import { openCoreSession } from "./tenancy/core-session";
import { idOf } from "./tenancy/reference-id";

import type { PayloadRequest, Endpoint } from "payload";

const id = z.guid().toLowerCase();
const query = z.object({ siteId: id, pageId: id, menuId: id.optional() });

const label = z
  .string()
  .nullish()
  .transform((value) => value?.trim() ?? "");

const link = z.object({
  label,
  page: z.guid().nullish(),
  href: z.string().nullish(),
});

const items = z.array(link.extend({ links: z.array(link).nullish() }));

function chosenPages(rows: z.output<typeof items>) {
  return rows.map((row) => ({
    label: row.label,
    pageId: row.page,
    items: (row.links ?? []).map((child) => ({
      label: child.label,
      pageId: child.page,
    })),
  }));
}

const publishedLink = z.object({
  label: z.string(),
  pageId: z.string().nullish(),
});

const publishedItems = z.array(
  publishedLink.extend({ items: z.array(publishedLink).default([]) }),
);

function placesOf(
  rows: z.output<typeof publishedItems>,
  pageId: string,
): MenuPlace[] {
  return rows.flatMap((row) => [
    ...(row.pageId === pageId ? [{ group: null, label: row.label }] : []),
    ...row.items
      .filter((child) => child.pageId === pageId)
      .map((child) => ({ group: row.label, label: child.label })),
  ]);
}

const menu = z.object({
  id: z.guid(),
  label: z.string(),
  purpose: z.enum(["primary", "footer"]).default("primary"),
  updatedAt: z.string(),
  items,
});

async function live(req: PayloadRequest, siteId: string, pageId: string) {
  const session = await openCoreSession(req);

  return session
    ? await readLiveMenuPlacements(session.client, {
        tenantId: session.tenantId,
        siteId,
        pageId,
      })
    : null;
}

async function saved(req: PayloadRequest, doc: JsonBodyObject) {
  const session = await openCoreSession(req);
  const read = session && (await readSavedMenu(req, session, doc));

  return read?.status === "ready"
    ? publishedItems.parse(read.body.items)
    : null;
}

const ports = { live, saved, find: actorFind };

function answer(body: JsonBodyObject, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export function createMenuPlacementsEndpoint({
  find,
  live: readLive,
  saved: readSaved,
}: typeof ports): Endpoint {
  return {
    method: "get",
    path: "/web-studio/menu-placements",
    handler: async (req) => {
      const actor = requireEditingActor(req);
      const { tenantId } = actor;

      const parsed = query.safeParse(
        Object.fromEntries(
          new URL(req.url ?? "https://admin.local").searchParams,
        ),
      );

      if (!parsed.success) {
        return answer({ error: "Choose a page on this website." }, 400);
      }

      const { siteId, pageId, menuId } = parsed.data;

      if (outsideWebsite(actor, siteId)) {
        return webStudioRefusalResponse("site_mismatch");
      }

      const [page] = await find(req, {
        collection: "pages",
        draft: true,
        limit: 1,
        select: { title: true, site: true, tenant: true },
        where: {
          and: [{ id: { equals: pageId } }, { site: { equals: siteId } }],
        },
      });

      if (
        page?.id !== pageId ||
        idOf(page.site) !== siteId ||
        idOf(page.tenant) !== tenantId
      ) {
        return answer({ error: "This page is unavailable." }, 404);
      }

      const found = await find(req, {
        collection: "navigation",
        where: menuId
          ? { and: [{ id: { equals: menuId } }, { site: { equals: siteId } }] }
          : { site: { equals: siteId } },
      });

      const readable = found.filter(
        (doc) =>
          idOf(doc.site) === siteId &&
          idOf(doc.tenant) === tenantId &&
          (!menuId || doc.id === menuId),
      );

      if (menuId && readable.length !== 1) {
        return answer({ error: "This menu is unavailable." }, 404);
      }

      const liveMenus = menuId
        ? null
        : await readLive(req, siteId, pageId).catch(() => null);

      const menus = await Promise.all(
        readable.map(async (doc) => {
          const { items: rows, ...summary } = menu.parse(doc);

          const published = rows.some((row) =>
            [row, ...(row.links ?? [])].some(({ href }) => href),
          )
            ? await readSaved(req, doc).catch(() => null)
            : null;

          const draftPlaces = placesOf(published ?? chosenPages(rows), pageId);

          const livePlaces = liveMenus
            ? (liveMenus.find((item) => item.menuId === doc.id)?.places ?? [])
            : null;

          return {
            ...summary,
            draft: draftPlaces.length > 0,
            live: livePlaces && livePlaces.length > 0,
            draftPlaces,
            livePlaces,
          };
        }),
      );

      return answer({
        page: { id: pageId, title: z.string().catch("").parse(page.title) },
        menus,
      });
    },
  };
}

export const webStudioMenuPlacementsEndpoint =
  createMenuPlacementsEndpoint(ports);
