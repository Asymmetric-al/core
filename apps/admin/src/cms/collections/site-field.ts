import { sameTenantOptions } from "./page-builders";
import { readEditingActor } from "../access/tenant-context";
import { actorFind } from "../ports/actor-port";

import type { Field, PayloadRequest } from "payload";

async function onlySiteId(req: PayloadRequest): Promise<string | undefined> {
  const actor = readEditingActor(req);

  if (!actor) {
    return undefined;
  }

  if (actor.siteId !== undefined) {
    return actor.siteId ?? undefined;
  }

  const [site, another] = await actorFind(req, {
    collection: "site-presentations",
    limit: 2,
  });

  return another ? undefined : site?.id;
}

export function siteField(): Field {
  return {
    name: "site",
    label: "Website",
    type: "relationship",
    relationTo: "site-presentations",
    required: true,
    defaultValue: async ({ req }) => await onlySiteId(req),
    filterOptions: sameTenantOptions,
    admin: {
      components: {
        Field:
          "/src/cms-ui/web-studio/sites/StudioSiteField.tsx#StudioSiteField",
      },
    },
  };
}
