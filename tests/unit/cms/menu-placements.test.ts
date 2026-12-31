import { randomUUID } from "node:crypto";

import { readLiveMenuPlacements } from "@asym/api/cms/publish/reads";
import { beforeEach, expect, test, vi } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { createMenuPlacementsEndpoint } from "../../../apps/admin/src/cms/menu-placements-endpoint";
import { createFakeSupabaseClient } from "../../../packages/api/tests/fixtures/fake-supabase-client";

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
    { label: "Home", sitePath: "/" },
    { label: "Partners", page: otherPage },
  ],
};

const footer = {
  ...main,
  id: otherMenu,
  label: "Below",
  purpose: "footer",
  items: [
    {
      kind: "group",
      label: " About us ",
      links: [
        { label: "Partners", page: otherPage },
        { label: "Our team ", page: pageId },
      ],
    },
  ],
};

type Ports = Parameters<typeof createMenuPlacementsEndpoint>[0];

const ports = {
  find: vi.fn<Ports["find"]>(),
  live: vi.fn<Ports["live"]>(),
  saved: vi.fn<Ports["saved"]>(),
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
  ports.find
    .mockReset()
    .mockImplementation(async (_req, options) =>
      options.collection === "pages" ? [page] : [main, footer],
    );
  ports.live.mockReset().mockResolvedValue([
    { menuId, places: [{ group: "Who we are", label: "Team" }] },
    { menuId: randomUUID(), places: [{ group: null, label: "Elsewhere" }] },
  ]);
  ports.saved.mockReset().mockResolvedValue(null);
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
        livePlaces: [],
        draftPlaces: [{ group: "About us", label: "Our team" }],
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
  expect(ports.saved).not.toHaveBeenCalled();
});

test("counts a typed address of the page in the draft as publishing does", async () => {
  const typed = {
    ...main,
    items: [
      { label: "Welcome", href: "https://mission.example/welcome?from=menu" },
      {
        kind: "group",
        label: "About us",
        links: [{ label: "Our team", page: pageId }],
      },
    ],
  };

  ports.find.mockImplementation(async (_req, options) =>
    options.collection === "pages" ? [page] : [typed],
  );
  ports.saved.mockResolvedValue([
    { label: "Welcome", pageId, items: [] },
    { label: "About us", items: [{ label: "Our team", pageId }] },
  ]);

  const typedPlace = { group: null, label: "Welcome" };
  const chosenPlace = { group: "About us", label: "Our team" };

  await expect((await read({ menuId })).json()).resolves.toMatchObject({
    menus: [{ draft: true, draftPlaces: [typedPlace, chosenPlace] }],
  });
  expect(ports.saved).toHaveBeenCalledWith(expect.anything(), typed);

  ports.saved.mockResolvedValue(null);
  await expect((await read({ menuId })).json()).resolves.toMatchObject({
    menus: [{ draft: true, draftPlaces: [chosenPlace] }],
  });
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
        { label: "Join us", page: pageId, prominent: true },
        ...footer.items,
      ],
    },
  ]);
  await expect((await read()).json()).resolves.toMatchObject({
    menus: [
      {
        draftPlaces: [
          { group: null, label: "Join us" },
          { group: "About us", label: "Our team" },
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
