import type { JsonBodyObject } from "../../lib/value-guards";
import {
  opensMenuHome,
  readLinksToPage,
  readLiveMenuPlacements,
  readMenuPageHead,
} from "@asym/api/cms/publish/reads";
import { z } from "zod";

import { outsideWebsite } from "./access/tenant-context";
import { webStudioRefusalResponse } from "./auth/web-studio-refusal";
import { actorFind, requireEditingActor } from "./ports/actor-port";
import {
  openCoreSession,
  readLinkedSiteHosts,
  readPublishHosts,
} from "./tenancy/core-session";
import { idOf } from "./tenancy/reference-id";

import type { Endpoint } from "payload";

const queryId = z.guid().toLowerCase();

const query = z.object({
  siteId: queryId,
  pageId: queryId,
  menuId: queryId.optional(),
});

const linkLabel = z
  .string()
  .nullish()
  .transform((value) => value?.trim() ?? "");

const link = z.object({
  id: z.string(),
  label: linkLabel,
  page: z.guid().nullish(),
  href: z.string().trim().nullish(),
  sitePath: z.string().nullish(),
});

const items = z
  .array(link.extend({ links: z.array(link).nullish() }))
  .transform((rows) =>
    rows.flatMap((row) => [
      { ...row, group: null },
      ...(row.links ?? []).map((child) => ({ ...child, group: row.label })),
    ]),
  );

const menu = z.object({
  id: z.guid(),
  label: z.string(),
  purpose: z.enum(["primary", "footer"]).default("primary"),
  updatedAt: z.string(),
  items,
});

type Session = ReturnType<typeof openCoreSession>;

async function head(pending: Session, siteId: string, pageId: string) {
  const session = await pending;

  return session
    ? await readMenuPageHead(session.client, {
        tenantId: session.tenantId,
        siteId,
        pageId,
      })
    : undefined;
}

async function hosts(pending: Session, siteId: string, links: string[]) {
  const session = await pending;

  if (!session || !links.some((href) => !href.startsWith("/"))) {
    return new Set<string>();
  }

  const resolved = await readLinkedSiteHosts(
    session,
    siteId,
    links,
    await readPublishHosts(session),
  );

  if (resolved.uncheckedHosts.size) {
    throw new Error("Couldn’t check the website’s addresses.");
  }

  return resolved.siteHosts;
}

async function live(
  pending: Session,
  siteId: string,
  pageId: string,
  home: boolean,
) {
  const session = await pending;

  return session
    ? await readLiveMenuPlacements(
        session.client,
        {
          tenantId: session.tenantId,
          siteId,
          pageId,
          home,
        },
        (links) => hosts(pending, siteId, links),
      )
    : null;
}

async function typed(
  pending: Session,
  siteId: string,
  pageId: string,
  hrefs: string[],
) {
  const session = await pending;

  return session
    ? await readLinksToPage(session.client, {
        tenantId: session.tenantId,
        siteId,
        pageId,
        hrefs,
      })
    : null;
}

const ports = { head, hosts, live, typed, find: actorFind };

function answer(body: JsonBodyObject, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export function createMenuPlacementsEndpoint({
  find,
  head: readHead,
  hosts: readHosts,
  live: readLive,
  typed: readTyped,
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

      const drafts = readable.map((doc) => {
        const { items: links, ...summary } = menu.parse(doc);

        const hrefs = links.flatMap(({ page: chosen, href }) =>
          !chosen && href ? [href] : [],
        );

        return { summary, links, hrefs };
      });

      const typedLinks = [...new Set(drafts.flatMap(({ hrefs }) => hrefs))];

      const session = openCoreSession(req).catch(() => null);

      const pageHead = await readHead(session, siteId, pageId).catch(
        () => undefined,
      );

      const home = pageHead?.status === "live" && pageHead.path === "/";

      const withdrawnAutomatically =
        pageHead?.status === "withdrawn" &&
        pageHead.withdrawal_cause !== "manual";

      const [liveMenus, addresses, siteHosts] = await Promise.all([
        menuId || pageHead === undefined
          ? null
          : readLive(session, siteId, pageId, home).catch(() => null),
        typedLinks.length && !withdrawnAutomatically && pageHead !== undefined
          ? readTyped(session, siteId, pageId, typedLinks).catch(() => null)
          : null,
        home ? readHosts(session, siteId, typedLinks).catch(() => null) : null,
      ]);

      const menus = drafts.map(({ summary, links, hrefs }) => {
        const draftPlaces = links.flatMap(
          ({ page: chosen, href, sitePath, id, group, label }) => {
            const place = { id, group, label };

            if (
              !chosen &&
              siteHosts &&
              opensMenuHome(href || sitePath, siteHosts)
            ) {
              return [{ ...place, home: true }];
            }

            return (
              chosen ? chosen === pageId : Boolean(href && addresses?.has(href))
            )
              ? [place]
              : [];
          },
        );

        const livePlaces = liveMenus
          ? (liveMenus.find((item) => item.menuId === summary.id)?.places ?? [])
          : null;

        const unknownHome =
          pageHead === undefined &&
          !draftPlaces.length &&
          links.some(
            ({ page: chosen, sitePath }) => !chosen && sitePath === "/",
          );

        const unchecked =
          unknownHome ||
          (hrefs.length > 0 && (!addresses || (home && !siteHosts)));

        return {
          ...summary,
          draftUnchecked: withdrawnAutomatically && hrefs.length > 0,
          draft: unchecked ? null : draftPlaces.length > 0,
          live: livePlaces && livePlaces.length > 0,
          draftPlaces,
          livePlaces,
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
