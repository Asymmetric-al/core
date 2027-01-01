import { z } from "zod";

import { MAX_SITE_PAGES } from "./page-limits";
import { readPayloadJsonBody } from "./payload-request-json";
import { actorFind, requireEditingActor } from "./ports/actor-port";
import { writeSitePageOrders } from "./ports/service-port";
import { idOf } from "./tenancy/reference-id";

import type { JsonBodyValue } from "../../lib/value-guards";
import type { Endpoint } from "payload";

const NO_STORE = { "Cache-Control": "private, no-store" };

function json(body: JsonBodyValue, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

const HEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuid = z
  .string()
  .regex(HEX_UUID)
  .transform((value) => value.toLowerCase());

const pageOrderBodySchema = z
  .strictObject({
    siteId: uuid,
    parentPage: uuid.nullable().optional().default(null),
    pages: z
      .array(
        z.strictObject({
          id: uuid,
          position: z.number().nonnegative().nullable(),
        }),
      )
      .min(1)
      .max(MAX_SITE_PAGES),
  })
  .refine(
    (input) =>
      new Set(input.pages.map((page) => page.id)).size === input.pages.length,
  );

function orderConflict() {
  return json(
    {
      error:
        "Somebody else changed these pages. Check the order, then move the page again.",
    },
    409,
  );
}

const pageOrderPorts = {
  find: actorFind,
  writeOrders: writeSitePageOrders,
};

export function createPageOrderEndpoint({
  find,
  writeOrders,
}: typeof pageOrderPorts): Endpoint {
  return {
    method: "post",
    path: "/web-studio/page-order",
    handler: async (req): Promise<Response> => {
      const actor = requireEditingActor(req);

      const parsed = await readPayloadJsonBody(req, pageOrderBodySchema, json);

      if (!parsed.ok) {
        return parsed.response;
      }

      const { siteId, parentPage, pages: wanted } = parsed.value;
      const orderedPageIds = wanted.map((page) => page.id);

      const pages = await find(req, {
        collection: "pages",
        draft: true,
        select: { site: true, parentPage: true },
        limit: 0,
        where: {
          and: [{ site: { equals: siteId } }, { id: { in: orderedPageIds } }],
        },
      });

      const byId = new Map(pages.map((page) => [page.id.toLowerCase(), page]));

      const allMatch = orderedPageIds.every((pageId) => {
        const page = byId.get(pageId);

        if (!page) {
          return false;
        }

        const pageSite = idOf(page.site)?.toLowerCase() ?? null;
        const pageParent = idOf(page.parentPage)?.toLowerCase() ?? null;

        return pageSite === siteId && pageParent === parentPage;
      });

      if (!allMatch) {
        return orderConflict();
      }

      const outcome = await writeOrders(req, {
        tenantId: actor.tenantId,
        siteId,
        parentPage,
        pages: wanted,
        locale: "en",
      });

      if (!outcome.ok) {
        if (outcome.reason === "busy") {
          return Response.json(
            {
              error: "Somebody else is changing the page structure. Try again.",
            },
            { status: 503, headers: NO_STORE },
          );
        }

        return orderConflict();
      }

      return Response.json(
        { positions: outcome.positions },
        { status: 200, headers: NO_STORE },
      );
    },
  };
}

export const webStudioPageOrderEndpoint =
  createPageOrderEndpoint(pageOrderPorts);
