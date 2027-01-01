import { readActiveStudioWebsites } from "@asym/api/cms/studio-sites";

import { isString } from "../../lib/value-guards";
import { actorFind, requireEditingActor } from "./ports/actor-port";
import { readStudioWebsites } from "./studio-websites";
import { openCoreSession } from "./tenancy/core-session";

import type { StudioWebsite } from "./studio-websites";
import type { Endpoint, PayloadRequest } from "payload";

const sitesPorts = { open: openCoreSession, find: actorFind };

const verifiedWebsites = new WeakMap<
  PayloadRequest,
  { user: PayloadRequest["user"]; sites: StudioWebsite[] }
>();

export function rememberVerifiedWebsite(
  req: PayloadRequest,
  user: PayloadRequest["user"],
  website: StudioWebsite | null,
) {
  verifiedWebsites.set(req, { user, sites: website ? [website] : [] });
}

export function readWebsitesForEditor(
  req: PayloadRequest,
  { open, find } = sitesPorts,
) {
  const actor = requireEditingActor(req);

  return readStudioWebsites({
    active: async () => {
      const session = await open(req);

      if (!session || session.tenantId !== actor.tenantId) {
        return null;
      }

      return await readActiveStudioWebsites(session.client, actor.tenantId);
    },
    presentations: async () => {
      const rows = await find(req, { collection: "site-presentations" });

      return rows.map(({ id, createdAt }) => ({
        id,
        createdAt: isString(createdAt) ? createdAt : "",
      }));
    },
  });
}

export function createSitesEndpoint(ports: typeof sitesPorts): Endpoint {
  return {
    method: "get",
    path: "/web-studio/sites",
    handler: async (req): Promise<Response> => {
      const actor = requireEditingActor(req);
      const verified = verifiedWebsites.get(req);

      const websites =
        verified && verified.user === req.user
          ? verified.sites
          : await readWebsitesForEditor(req, ports);

      const sites =
        actor.siteId === undefined
          ? websites
          : websites?.filter((site) => site.id === actor.siteId);

      const headers = { "Cache-Control": "private, no-store" };

      if (!sites) {
        return Response.json(
          { error: "Web Studio couldn't check your websites. Try again." },
          { status: 503, headers },
        );
      }

      return Response.json({ sites }, { headers });
    },
  };
}

export const webStudioSitesEndpoint = createSitesEndpoint(sitesPorts);
