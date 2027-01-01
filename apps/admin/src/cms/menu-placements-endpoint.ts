import type { JsonBodyObject } from "../../lib/value-guards";
import { readLiveMenuPlacements } from "@asym/api/cms/publish/reads";
import { z } from "zod";

import { outsideWebsite } from "./access/tenant-context";
import { webStudioRefusalResponse } from "./auth/web-studio-refusal";
import { actorFind, requireEditingActor } from "./ports/actor-port";
import { openCoreSession } from "./tenancy/core-session";
import { idOf } from "./tenancy/reference-id";

import type { PayloadRequest, Endpoint } from "payload";

const id = z.guid().toLowerCase();
const query = z.object({ siteId: id, pageId: id, menuId: id.optional() });

const link = z.object({ page: z.guid().nullish() });
const items = z.array(link.extend({ links: z.array(link).nullish() }));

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

const ports = { live, find: actorFind };

function answer(body: JsonBodyObject, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export function createMenuPlacementsEndpoint({
  find,
  live: readLive,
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

      const liveIds = menuId
        ? null
        : await readLive(req, siteId, pageId).catch(() => null);

      const menus = readable.map((doc) => {
        const { items: rows, ...summary } = menu.parse(doc);

        return {
          ...summary,
          draft: rows.some(
            (row) =>
              row.page === pageId ||
              row.links?.some((child) => child.page === pageId),
          ),
          live: liveIds?.includes(doc.id) ?? null,
        };
      });

      return answer({
        page: { id: pageId, title: z.string().catch("").parse(page.title) },
        menus,
      });
    },
  };
}

export const webStudioMenuPlacementsEndpoint =
  createMenuPlacementsEndpoint(ports);
