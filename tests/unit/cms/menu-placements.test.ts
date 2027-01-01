import { randomUUID } from "node:crypto";

import { readLiveMenuPlacements } from "@asym/api/cms/publish/reads";
import { beforeEach, expect, test, vi } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { createMenuPlacementsEndpoint } from "../../../apps/admin/src/cms/menu-placements-endpoint";
import { createFakeSupabaseClient } from "../../../packages/api/tests/fixtures/fake-supabase-client";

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
  items: [{ sitePath: "/" }, { page: otherPage }],
};

const footer = {
  ...main,
  id: otherMenu,
  label: "Below",
  purpose: "footer",
  items: [{ kind: "group", links: [{ page: pageId }] }],
};

type Ports = Parameters<typeof createMenuPlacementsEndpoint>[0];

const ports = { find: vi.fn<Ports["find"]>(), live: vi.fn<Ports["live"]>() };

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
  ports.live.mockReset().mockResolvedValue([menuId, randomUUID()]);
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
      },
      {
        id: otherMenu,
        purpose: "footer",
        label: "Below",
        updatedAt: main.updatedAt,
        live: false,
        draft: true,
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
});

test("keeps a live menu link visible when a fund on the linked page closes", async () => {
  const client = createFakeSupabaseClient(async (_input, init) =>
    Response.json(
      new Headers(init?.headers).get("x-asym-live-fund-links") === "1"
        ? [menuId]
        : [],
    ),
  );

  await expect(
    readLiveMenuPlacements(client, { tenantId, siteId, pageId }),
  ).resolves.toEqual([menuId]);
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
      { live: null, draft: false },
      { live: null, draft: true },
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
