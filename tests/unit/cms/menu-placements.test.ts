import { randomUUID } from "node:crypto";

import {
  readLinksToPage,
  readMenuPageHead,
  readLiveMenuPlacements,
} from "@asym/api/cms/publish/reads";
import { beforeEach, expect, test, vi } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { createMenuPlacementsEndpoint } from "../../../apps/admin/src/cms/menu-placements-endpoint";
import { strictTableClient } from "../../../packages/api/tests/fixtures/strict-table-client";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";

import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";

const tenantId = randomUUID();
const siteId = randomUUID();
const pageId = randomUUID();
const menuId = randomUUID();
const otherPage = randomUUID();
const otherMenu = randomUUID();

const staff = {
  id: randomUUID(),
  collection: "principal-links",
  tenantId,
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

const page = { id: pageId, title: "Welcome", site: siteId, tenant: tenantId };

const main = {
  id: menuId,
  tenant: tenantId,
  site: siteId,
  label: "Top",
  purpose: "primary",
  updatedAt: "2026-12-29T12:30:00Z",
  items: [
    { id: "home", label: "Home", sitePath: "/" },
    { id: "partners", label: "Partners", page: otherPage },
  ],
};

const footer = {
  ...main,
  id: otherMenu,
  label: "Below",
  purpose: "footer",
  items: [
    {
      id: "about",
      kind: "group",
      label: " About us ",
      links: [
        { id: "partners", label: "Partners", page: otherPage },
        { id: "team", label: "Our team ", page: pageId },
      ],
    },
  ],
};

type Ports = Parameters<typeof createMenuPlacementsEndpoint>[0];

const ports = {
  head: vi.fn<Ports["head"]>(),
  hosts: vi.fn<Ports["hosts"]>(),
  find: vi.fn<Ports["find"]>(),
  live: vi.fn<Ports["live"]>(),
  typed: vi.fn<Ports["typed"]>(),
};

async function read(
  params: Record<string, string> = {},
  user:
    | (Omit<typeof staff, "staffRole"> & {
        staffRole: string | null;
        siteId?: string | null;
      })
    | null = staff,
) {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  const query = new URLSearchParams({ pageId, siteId, ...params });

  const req = await createPayloadRequest({
    payload,
    user,
    req: new Request(
      `https://admin.test/web-studio/api/web-studio/menu-placements?${query}`,
    ),
  });

  return await createMenuPlacementsEndpoint(ports).handler(req);
}

beforeEach(() => {
  ports.hosts
    .mockReset()
    .mockResolvedValue(new Set(["hope.example", "also.example"]));
  ports.head.mockReset().mockResolvedValue({
    status: "live",
    path: "/team",
    withdrawal_cause: null,
  });

  ports.find
    .mockReset()
    .mockImplementation(async (_req, options) =>
      options.collection === "pages" ? [page] : [main, footer],
    );
  ports.live.mockReset().mockResolvedValue([
    { menuId, places: [{ group: "Who we are", label: "Team" }] },
    { menuId: randomUUID(), places: [{ group: null, label: "Elsewhere" }] },
  ]);
  ports.typed.mockReset().mockResolvedValue(null);
});

test("compares the two readable menu drafts with live links by page identity, including an unpublished removal", async () => {
  const response = await read();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  await expect(response.json()).resolves.toEqual({
    page: { id: pageId, title: "Welcome" },
    menus: [
      {
        id: menuId,
        purpose: "primary",
        label: "Top",
        updatedAt: main.updatedAt,
        live: true,
        draft: false,
        draftUnchecked: false,
        livePlaces: [{ group: "Who we are", label: "Team" }],
        draftPlaces: [],
      },
      {
        id: otherMenu,
        purpose: "footer",
        label: "Below",
        updatedAt: main.updatedAt,
        live: false,
        draft: true,
        draftUnchecked: false,
        livePlaces: [],
        draftPlaces: [{ id: "team", group: "About us", label: "Our team" }],
      },
    ],
  });
  expect(ports.find).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      collection: "pages",
      draft: true,
      where: {
        and: [{ id: { equals: pageId } }, { site: { equals: siteId } }],
      },
    }),
  );
  expect(ports.find).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      collection: "navigation",
      where: { site: { equals: siteId } },
    }),
  );
  expect(ports.typed).not.toHaveBeenCalled();
});

test("identifies Home in a group on the current home page and when reopening the draft", async () => {
  ports.head.mockResolvedValue({
    status: "live",
    path: "/",
    withdrawal_cause: null,
  });

  const items = [{ id: "group", label: "Visit", links: [main.items[0]] }];

  for (const params of [undefined, { menuId }]) {
    ports.find
      .mockResolvedValueOnce([page])
      .mockResolvedValueOnce([{ ...main, items }]);
    await expect((await read(params)).json()).resolves.toMatchObject({
      menus: [
        {
          draft: true,
          draftPlaces: [
            { id: "home", group: "Visit", label: "Home", home: true },
          ],
        },
      ],
    });
  }
});

test("recognizes the website’s own Home addresses in the draft", async () => {
  ports.head.mockResolvedValue({
    status: "live",
    path: "/",
    withdrawal_cause: null,
  });
  ports.typed.mockResolvedValue(new Set());
  ports.find.mockResolvedValueOnce([page]).mockResolvedValueOnce([
    {
      ...main,
      items: [
        { id: "typed", href: "https://also.example/" },
        { id: "query", href: "/?from=menu" },
        { id: "other", href: "https://outside.example/" },
        { id: "picked", page: pageId, href: "/" },
      ],
    },
  ]);

  const response = await read();

  await expect(response.json()).resolves.toMatchObject({
    menus: [
      {
        draft: true,
        draftPlaces: [
          { id: "typed", home: true },
          { id: "query", home: true },
          { id: "picked" },
        ],
      },
    ],
  });
});

test("keeps an unreadable publication state distinct from an unpublished page", async () => {
  ports.head
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(null);
  ports.typed.mockResolvedValue(new Set());

  for (const expected of [null, false]) {
    ports.find
      .mockResolvedValueOnce([page])
      .mockResolvedValueOnce([
        main,
        { ...footer, items: [{ id: "typed", href: "/team" }] },
      ]);

    await expect((await read()).json()).resolves.toMatchObject({
      menus: [
        { draft: expected, live: expected === null ? null : true },
        { draft: expected, live: expected },
      ],
    });
  }
});

test.each(["no address", "no public row", "different website", "error"])(
  "finishes the public Home check according to the website answer: %s",
  async (result) => {
    const client = createFakeSupabaseClient(async (input) => {
      const path = postgrestRequestUrl(input).pathname;

      if (path.endsWith("/web_studio_site_live_host")) {
        return Response.json(
          result === "no address" ? [] : [{ host: "hope.example" }],
        );
      }

      if (path.endsWith("/read_public_site")) {
        if (result === "error") {
          return Response.json({}, { status: 403 });
        }

        return Response.json(
          result === "different website" ? [{ site_id: randomUUID() }] : [],
        );
      }

      return Response.json([]);
    });

    await expect(
      readLiveMenuPlacements(client, { tenantId, siteId, pageId, home: true }),
    ).resolves.toEqual(
      result === "different website" || result === "error" ? null : [],
    );
  },
);

test("distinguishes a failed page read from a successful read without a row", async () => {
  const client = createFakeSupabaseClient(async () =>
    Response.json({}, { status: 403 }),
  );

  await expect(
    readMenuPageHead(client, { tenantId, siteId, pageId }),
  ).resolves.toBeUndefined();
});

test("uses the selected website’s live page and the Home links visitors see in each menu", async () => {
  const scope = { tenantId, siteId, pageId };

  const base = {
    tenant_id: tenantId,
    site_id: siteId,
    locale: "en",
    status: "live",
  };

  const current = { ...base, doc_kind: "page", doc_id: pageId, path: "/" };

  const nav = {
    ...base,
    doc_kind: "navigation",
    doc_id: menuId,
    menu_purpose: "primary",
  };

  const tables = strictTableClient({
    site_release_heads: [
      current,
      { ...current, tenant_id: randomUUID(), path: "/away" },
      nav,
      { ...nav, doc_id: otherMenu, site_id: randomUUID() },
    ],
  });

  const client = createFakeSupabaseClient(async (input) => {
    if (
      postgrestRequestUrl(input).pathname.endsWith("/web_studio_site_live_host")
    ) {
      return Response.json([{ host: "hope.example" }]);
    }

    if (
      postgrestRequestUrl(input).pathname.endsWith(
        "/web_studio_menu_placements_v2",
      )
    ) {
      return Response.json([
        liveMenu([
          shown("Chosen", "/", true),
          shown("Before", "https://hope.example/?old", true),
        ]),
      ]);
    }

    return Response.json([
      {
        site_id: siteId,
        navigation: {
          items: [
            { label: "Chosen", href: "/" },
            { label: "Before", href: "https://hope.example/?old" },
            { label: "Other", href: "https://away.example/" },
            { label: "Own", href: "https://hope.example/" },
            {
              label: "Visit",
              items: [
                { label: "Welcome", href: "/?from=menu" },
                { label: "Again", href: "/?from=menu" },
              ],
            },
            { label: "People", href: "/team" },
          ],
        },
      },
    ]);
  });

  Object.assign(client, { from: (table: string) => tables.from(table) });
  await expect(readMenuPageHead(client, scope)).resolves.toMatchObject({
    status: "live",
    path: "/",
  });
  await expect(
    readLiveMenuPlacements(client, { ...scope, home: true }),
  ).resolves.toEqual([
    {
      menuId,
      places: [
        { group: null, label: "Chosen" },
        { group: null, label: "Before" },
        { group: null, label: "Own", home: true },
        { group: "Visit", label: "Welcome", home: true },
      ],
    },
  ]);
});

const chosen = { id: "chosen", label: "Chosen", page: pageId, href: "/stale" };

test("asks once for typed addresses in both menus and counts each link beside unfinished ones", async () => {
  const direct = "/about/team";
  const fromMenu = "https://hope.example/about/team?from=menu";

  ports.find.mockResolvedValueOnce([page]).mockResolvedValueOnce([
    {
      ...main,
      items: [
        { id: "first", label: "Our team", href: fromMenu },
        { id: "camp", label: "Camp", page: otherPage, href: direct },
        { id: "blank", label: "", href: direct },
        { id: "later", label: "Unfinished", href: " " },
      ],
    },
    {
      ...footer,
      items: [
        {
          id: "about",
          label: " About ",
          links: [
            { id: "again", label: "People ", href: ` ${direct} ` },
            { id: "more", label: "More", href: "/more" },
            chosen,
          ],
        },
      ],
    },
    { ...main, site: randomUUID(), items: [{ id: "other", href: "/other" }] },
  ]);
  ports.typed.mockResolvedValue(new Set([direct, fromMenu]));

  const response = await read();

  expect(ports.typed).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    siteId,
    pageId,
    [fromMenu, direct, "/more"],
  );
  await expect(response.json()).resolves.toMatchObject({
    menus: [
      {
        draft: true,
        draftPlaces: [
          { id: "first", group: null, label: "Our team" },
          { id: "blank", group: null, label: "" },
        ],
      },
      {
        draft: true,
        draftPlaces: [
          { id: "again", group: "About", label: "People" },
          { id: "chosen", group: "About", label: "Chosen" },
        ],
      },
    ],
  });
});

test("counts a chosen page without checking a leftover address", async () => {
  ports.find
    .mockResolvedValueOnce([page])
    .mockResolvedValueOnce([{ ...main, items: [chosen] }]);
  await expect((await read()).json()).resolves.toMatchObject({
    menus: [{ draft: true, draftPlaces: [{ id: "chosen" }] }],
  });
  expect(ports.typed).not.toHaveBeenCalled();
});

test.each(["worker_restriction", null, "manual"])(
  "checks typed links according to the withdrawal cause %s",
  async (cause) => {
    ports.head.mockResolvedValue({
      status: "withdrawn",
      path: null,
      withdrawal_cause: cause,
    });

    ports.typed.mockResolvedValue(new Set());

    ports.find.mockResolvedValueOnce([page]).mockResolvedValueOnce([
      { ...main, items: [{ id: "typed", href: "/about/team" }] },
      { ...footer, items: [chosen] },
    ]);

    await expect((await read()).json()).resolves.toMatchObject({
      menus: [
        {
          draft: cause === "manual" ? false : null,
          draftUnchecked: cause !== "manual",
        },
        { draft: true },
      ],
    });
  },
);

test("only menus with typed links are uncertain when the check fails", async () => {
  const typed = { id: "typed", href: "/about/team" };

  for (const items of [[typed], [chosen, typed]]) {
    ports.find.mockResolvedValueOnce([page]).mockResolvedValueOnce([
      { ...main, items },
      { ...footer, items: [chosen] },
    ]);
    await expect((await read()).json()).resolves.toMatchObject({
      menus: [
        {
          draft: null,
          draftPlaces: items.length === 1 ? [] : [{ id: "chosen" }],
        },
        { draft: true, draftPlaces: [{ id: "chosen" }] },
      ],
    });
    ports.typed.mockRejectedValue(new Error("offline"));
  }
});

test("distinguishes no matches from a missing or invalid answer about typed links", async () => {
  const hrefs = ["/team", "/about"];

  const links = (answer: unknown) =>
    readLinksToPage(
      createFakeSupabaseClient(async () => Response.json(answer)),
      { tenantId, siteId, pageId, hrefs },
    );

  await expect(links([])).resolves.toEqual(new Set());
  await expect(links(["/team"])).resolves.toEqual(new Set(["/team"]));

  for (const invalid of [null, {}, ["/team", null], ["/another"]]) {
    await expect(links(invalid)).resolves.toBeNull();
  }
});

const shown = (label: string, href: string, placement = false) => ({
  label,
  href,
  placement,
});

const liveMenu = (
  items: JsonBodyObject[],
  purpose: "primary" | "footer" = "primary",
) => ({ menuId, purpose, body: { label: "Top", purpose, items } });

async function livePlaces(answer: unknown, header = "1") {
  const client = createFakeSupabaseClient(async (_input, init) =>
    Response.json(
      new Headers(init?.headers).get("x-asym-live-fund-links") === header
        ? answer
        : [],
    ),
  );

  return await readLiveMenuPlacements(client, { tenantId, siteId, pageId });
}

test("names the group and label of every live link to the page and no other link, even after a fund on that page closes", async () => {
  await expect(
    livePlaces([
      liveMenu([
        shown("Give", "/about/team?from=button", true),
        shown("Contact", "/contact"),
        {
          label: " About us ",
          items: [
            shown("History", "/about/history"),
            shown(" Our team ", "/about/team", true),
          ],
        },
      ]),
    ]),
  ).resolves.toEqual([
    {
      menuId,
      places: [
        { group: null, label: "Give" },
        { group: "About us", label: "Our team" },
      ],
    },
  ]);
});

test("reports only the places the public website draws, after its limits, repeats and label checks", async () => {
  const full = Array.from({ length: 4 }, (_, index) =>
    shown(`Page ${index}`, `/page-${index}`),
  );

  for (const [items, purpose] of [
    [[...full, shown("Fifth", "/about/team", true)], "footer"],
    [
      [shown("Team", "/about/team"), shown("Again", "/about/team", true)],
      "primary",
    ],
    [[shown("Turned\u202Earound", "/about/team", true)], "primary"],
    [
      [{ label: "Bell\u0007", items: [shown("Team", "/about/team", true)] }],
      "primary",
    ],
  ] as const) {
    await expect(livePlaces([liveMenu([...items], purpose)])).resolves.toEqual([
      { menuId, places: [] },
    ]);
  }

  await expect(
    livePlaces([
      {
        ...liveMenu([shown("Team", "/about/team", true)]),
        purpose: "footer",
      },
    ]),
  ).resolves.toEqual([{ menuId, places: [] }]);
});

test("treats a refused answer and one without places as a failed check, never as an empty menu", async () => {
  await expect(livePlaces(null)).resolves.toBeNull();
  await expect(livePlaces([menuId])).resolves.toBeNull();
  await expect(livePlaces([])).resolves.toEqual([]);
});

test("requires an editor and allows staff who can edit without publishing", async () => {
  await expect(read({}, { ...staff, staffRole: null })).rejects.toMatchObject({
    status: 403,
  });
  expect(ports.find).not.toHaveBeenCalled();
  expect(ports.live).not.toHaveBeenCalled();
  expect((await read({}, { ...staff, staffRole: "finance" })).status).toBe(200);
  expect(ports.live).toHaveBeenCalledOnce();
});

test.each([randomUUID(), null])(
  "refuses menus of a website that is not selected (case %#) before reading",
  async (selected) => {
    const response = await read({}, { ...staff, siteId: selected });
    expect(response.status).toBe(409);
    expect(response.headers.get("x-asym-web-studio-refusal")).toBe(
      "site_mismatch",
    );
    expect(ports.find).not.toHaveBeenCalled();
    expect(ports.live).not.toHaveBeenCalled();
  },
);

test("knows the chosen website and its page by their IDs in capital letters too", async () => {
  const response = await read(
    { siteId: siteId.toUpperCase(), pageId: pageId.toUpperCase() },
    { ...staff, siteId },
  );

  expect(response.status).toBe(200);
});

test("keeps a failed live read distinct from an absent link", async () => {
  ports.live.mockResolvedValue(null);
  await expect((await read()).json()).resolves.toMatchObject({
    menus: [
      { live: null, livePlaces: null, draft: false },
      { live: null, livePlaces: null, draft: true },
    ],
  });
  ports.live.mockRejectedValue(new Error("offline"));
  await expect((await read()).json()).resolves.toMatchObject({
    menus: [{ live: null }, { live: null }],
  });
});

test("lists each saved draft link to the page, so a button and a grouped link both show", async () => {
  ports.find.mockResolvedValueOnce([page]).mockResolvedValueOnce([
    {
      ...main,
      items: [
        { id: "join", label: "Join us", page: pageId, prominent: true },
        ...footer.items,
      ],
    },
  ]);
  await expect((await read()).json()).resolves.toMatchObject({
    menus: [
      {
        draftPlaces: [
          { id: "join", group: null, label: "Join us" },
          { id: "team", group: "About us", label: "Our team" },
        ],
      },
    ],
  });
});

test("rechecks both documents before prefilling and refuses a different website, a stale choice or another organization", async () => {
  for (const [field, value] of [
    ["site", randomUUID()],
    ["tenant", randomUUID()],
    ["id", randomUUID()],
  ] as const) {
    ports.find.mockResolvedValueOnce([{ ...page, [field]: value }]);
    expect((await read({ menuId })).status).toBe(404);
    ports.find
      .mockResolvedValueOnce([page])
      .mockResolvedValueOnce([{ ...main, [field]: value }]);
    expect((await read({ menuId })).status).toBe(404);
  }

  expect(ports.live).not.toHaveBeenCalled();
  await expect(read({}, null)).rejects.toMatchObject({ status: 403 });
});

test("rechecks the page title and draft membership without reading a public body for a shortcut", async () => {
  const response = await read({ menuId: otherMenu });
  await expect(response.json()).resolves.toMatchObject({
    page: { id: pageId, title: "Welcome" },
    menus: [{ id: otherMenu, draft: true }],
  });
  expect(ports.live).not.toHaveBeenCalled();
});
