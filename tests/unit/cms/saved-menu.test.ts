import { randomUUID } from "node:crypto";

import { describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { createMenuPlacementsEndpoint } from "../../../apps/admin/src/cms/menu-placements-endpoint";
import {
  readLinksToPage,
  readSavedMenu,
} from "../../../apps/admin/src/cms/preview/saved-menu";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";

import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";

const tenantId = randomUUID();
const siteId = randomUUID();
const pageId = randomUUID();
const host = "hope.example";

const answers: JsonBodyObject = {
  admit_public_request_v2: [
    {
      tenant_id: tenantId,
      release_id: null,
      listed: null,
      site_id: siteId,
      generation: 1,
    },
  ],
  web_studio_live_site_pages: [
    { doc_id: pageId, path: "/about/team" },
    { doc_id: randomUUID(), path: "/partners" },
  ],
  web_studio_publish_hosts: [{ host }],
  web_studio_page_links: {
    links: {},
    redirects: {},
    returning: {},
    unchangedParent: false,
  },
};

function core(changed: JsonBodyObject) {
  const client = createFakeSupabaseClient(async (input) => {
    const command = postgrestRequestUrl(input).pathname.split("/").at(-1);
    const answer = { ...answers, ...changed }[command ?? ""] ?? null;

    return answer === null
      ? Response.json({ message: "offline" }, { status: 503 })
      : Response.json(answer);
  });

  return { client, tenantId };
}

async function request(options: Parameters<typeof createPayloadRequest>[0]) {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  return await createPayloadRequest({ ...options, payload });
}

const typed = (id: string, label: string, path: string) => ({
  id,
  label,
  href: `https://${host}${path}`,
});

const menu = (items: JsonBodyObject[]) => ({
  id: randomUUID(),
  tenant: tenantId,
  site: siteId,
  label: "Top",
  purpose: "primary",
  updatedAt: "2026-12-29T12:30:00Z",
  items,
});

test("doesn’t prepare a menu while the website behind a typed address can’t be confirmed", async () => {
  const read = async (changed: JsonBodyObject = {}) =>
    await readSavedMenu(
      await request({}),
      core(changed),
      menu([typed("a", "Our team", "/about/team")]),
    );

  await expect(read()).resolves.toMatchObject({ status: "ready" });
  await expect(read({ admit_public_request_v2: null })).resolves.toEqual({
    status: "unavailable",
  });
});

describe("finding a page in a menu draft", () => {
  async function draft(items: JsonBodyObject[], changed: JsonBodyObject = {}) {
    const { handler } = createMenuPlacementsEndpoint({
      find: async (_req, { collection }) =>
        collection === "pages"
          ? [{ id: pageId, title: "Team", site: siteId, tenant: tenantId }]
          : [menu(items)],
      live: async () => [],
      typed: async (req, doc, page) =>
        await readLinksToPage(req, core(changed), doc, page),
    });

    const response = await handler(
      await request({
        user: {
          id: randomUUID(),
          collection: "principal-links",
          tenantId,
          assignmentId: randomUUID(),
          staffRole: "development",
          isTenantAdmin: false,
        },
        req: new Request(
          `https://admin.test/web-studio/api/web-studio/menu-placements?${new URLSearchParams({ siteId, pageId })}`,
        ),
      }),
    );

    const [found] = z
      .object({
        menus: z.array(
          z.object({
            draft: z.boolean().nullable(),
            draftPlaces: z.array(
              z.object({ group: z.string().nullable(), label: z.string() }),
            ),
          }),
        ),
      })
      .parse(await response.json()).menus;

    return found;
  }

  it("counts each link for itself beside links that can’t be published yet", async () => {
    await expect(
      draft([
        typed("a", "Our team", "/about/team?from=menu"),
        { id: "b", label: "Camp", page: randomUUID() },
        typed("c", "", "/about/team"),
        { id: "d", label: "Old link", href: "/about/team" },
        typed("e", "Partners", "/partners"),
        {
          id: "f",
          label: "Elsewhere",
          href: "https://give.example/about/team",
        },
        {
          id: "g",
          kind: "group",
          label: " About us ",
          links: [
            typed("h", "People ", "/about/team"),
            { id: "i", label: "Chosen", page: pageId },
          ],
        },
      ]),
    ).resolves.toEqual({
      draft: true,
      draftPlaces: [
        { group: null, label: "Our team" },
        { group: null, label: "" },
        { group: null, label: "Old link" },
        { group: "About us", label: "People" },
        { group: "About us", label: "Chosen" },
      ],
    });
  });

  it("counts an address that the page has left or that was repaired by hand, but not one whose own page was replaced", async () => {
    await expect(
      draft(
        [
          typed("a", "Left", "/team"),
          typed("b", "Repaired", "/who-we-are"),
          typed("c", "Replaced", "/volunteers"),
          typed("d", "Another page", "/friends"),
          typed("e", "No page", "/camp"),
        ],
        {
          web_studio_page_links: {
            links: {
              "/team": "/about/team",
              "/who-we-are": "/about/team",
              "/volunteers": "/about/team",
              "/friends": "/partners",
            },
            redirects: {
              "/who-we-are": "repair",
              "/volunteers": "replacement",
            },
            returning: {},
            unchangedParent: false,
          },
        },
      ),
    ).resolves.toEqual({
      draft: true,
      draftPlaces: [
        { group: null, label: "Left" },
        { group: null, label: "Repaired" },
      ],
    });
  });

  it("still counts its links after the page was taken offline by hand", async () => {
    await expect(
      draft(
        [
          typed("a", "Our team", "/about/team"),
          typed("b", "Repaired", "/who-we-are"),
          typed("c", "Camp", "/camp"),
        ],
        {
          web_studio_live_site_pages: [],
          web_studio_page_links: {
            links: {},
            redirects: {},
            returning: { "/about/team": "page", "/who-we-are": "repair" },
            unchangedParent: false,
          },
        },
      ),
    ).resolves.toEqual({
      draft: true,
      draftPlaces: [
        { group: null, label: "Our team" },
        { group: null, label: "Repaired" },
      ],
    });
  });

  it("leaves out the address of Home, which stays with the website and not with a page", async () => {
    await expect(
      draft([typed("a", "Home", "/"), typed("b", "Welcome", "/welcome")], {
        web_studio_live_site_pages: [{ doc_id: pageId, path: "/" }],
        web_studio_page_links: {
          links: { "/welcome": "/" },
          redirects: {},
          returning: {},
          unchangedParent: false,
        },
      }),
    ).resolves.toEqual({
      draft: true,
      draftPlaces: [{ group: null, label: "Welcome" }],
    });
  });

  it.each([
    ["the website behind an address", "admit_public_request_v2"],
    ["which page an address leads to", "web_studio_page_links"],
    ["which pages are live", "web_studio_live_site_pages"],
  ])(
    "never calls a link missing while Core can’t find out %s",
    async (_what, command) => {
      const offline = { [command]: null };

      const items = [
        typed("a", "Our team", "/team"),
        { id: "b", label: "Chosen", page: pageId },
      ];

      await expect(draft(items, offline)).resolves.toEqual({
        draft: null,
        draftPlaces: [{ group: null, label: "Chosen" }],
      });
      await expect(draft(items.slice(0, 1), offline)).resolves.toEqual({
        draft: null,
        draftPlaces: [],
      });
      await expect(draft(items.slice(1), offline)).resolves.toMatchObject({
        draft: true,
      });
    },
  );
});
