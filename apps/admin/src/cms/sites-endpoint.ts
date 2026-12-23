import { readSiteLiveHost } from "@asym/api/cms/publish/reads";

import { isString } from "../../lib/value-guards";
import { actorFind, requireEditingActor } from "./ports/actor-port";
import { openCoreSession } from "./tenancy/core-session";

import type { ActorDocument } from "./ports/actor-port";
import type { CoreSession } from "./tenancy/core-session";
import type { Endpoint } from "payload";

const sitesPorts = { open: openCoreSession, find: actorFind };

function createdAtOf(site: ActorDocument): string {
  return isString(site.createdAt) ? site.createdAt : "";
}

function byAge(left: ActorDocument, right: ActorDocument): number {
  return (
    createdAtOf(left).localeCompare(createdAtOf(right)) ||
    left.id.localeCompare(right.id)
  );
}

async function liveHostOf(
  session: CoreSession | null,
  siteId: string,
): Promise<string | null> {
  if (!session) {
    return null;
  }

  const read = await readSiteLiveHost(session.client, {
    tenantId: session.tenantId,
    siteId,
  });

  return read.ok ? read.host : null;
}

export function createSitesEndpoint({
  open,
  find,
}: typeof sitesPorts): Endpoint {
  return {
    method: "get",
    path: "/web-studio/sites",
    handler: async (req): Promise<Response> => {
      requireEditingActor(req);

      const [session, found] = await Promise.all([
        open(req),
        find(req, { collection: "site-presentations" }),
      ]);

      const sites = await Promise.all(
        [...found].sort(byAge).map(async ({ id }, index) => ({
          id,
          label: (await liveHostOf(session, id)) ?? `Site ${index + 1}`,
        })),
      );

      return Response.json(
        { sites },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    },
  };
}

export const webStudioSitesEndpoint = createSitesEndpoint(sitesPorts);
