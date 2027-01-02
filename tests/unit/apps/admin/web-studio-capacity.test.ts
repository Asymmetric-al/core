import { afterEach, expect, test, vi } from "vitest";

import { createPayloadRequest } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { loadWithLimits } from "../../../fixtures/cms-capacity";
import {
  coreSession,
  fakePayload,
  LATEST_PAGE,
} from "./web-studio-dashboard-payload";

const HIDDEN_PAGE = "6b222222-2222-4222-8222-222222222222";

afterEach(() => {
  vi.restoreAllMocks();
});

test("dashboard queries and the activity widget follow their own profile sizes", async () => {
  const { loadWebStudioDashboardData: load } = await loadWithLimits(
    [
      ["studio.activityRows", 2],
      ["studio.dashboardRows", 1],
    ],
    () =>
      import("../../../../apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data"),
  );

  const { DASHBOARD_DOCUMENTS_PAGE_SIZE } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/dashboard/dashboard-documents");

  const fixture = await fakePayload();

  const result = await load({
    payload: fixture.payload,
    req: fixture.req,
    open: coreSession({
      [LATEST_PAGE]: "not_shown",
      [HIDDEN_PAGE]: "not_shown",
    }),
    permissions: undefined,
  });

  expect(DASHBOARD_DOCUMENTS_PAGE_SIZE).toBe(2);
  expect(result.recent).toHaveLength(1);
  expect(result.pagesToCheck.items).toHaveLength(1);
  expect(result.pagesToCheck.more).toBe(1);
  expect(
    new Set(fixture.find.mock.calls.map(([query]) => query.limit)),
  ).toEqual(new Set([1]));
});

test("a broken dashboard limit reads no list whole and shows all three as unread", async () => {
  const { loadWebStudioDashboardData: load } = await loadWithLimits(
    [["studio.dashboardRows", 0]],
    () =>
      import("../../../../apps/admin/src/cms-ui/web-studio/dashboard/load-dashboard-data"),
  );

  const { WEB_STUDIO_COLLECTIONS } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/collections/config");

  const fixture = await fakePayload();

  const result = await load({
    payload: fixture.payload,
    req: fixture.req,
    open: coreSession(
      { [LATEST_PAGE]: "not_shown" },
      {
        rows: [
          {
            id: HIDDEN_PAGE,
            at: "2026-11-07T21:06:00.000Z",
            safetyHoldLifted: false,
          },
        ],
      },
    ),
    permissions: undefined,
  });

  expect(fixture.find.mock.calls.map(([query]) => query.limit)).not.toContain(
    0,
  );
  expect(result.pagesToCheck).toEqual({ items: [], more: 0, unchecked: "all" });
  expect(result.takenDown).toEqual({ items: [], more: 0, failed: true });
  expect(result.recent).toEqual([]);
  expect(result.recentFailedCollections).toBe(WEB_STUDIO_COLLECTIONS.length);
  expect(
    result.groups.flatMap(({ collections }) => collections),
  ).toContainEqual(expect.objectContaining({ slug: "pages", total: 14 }));
});

test.each(["pages", "navigation", "forms", "media"] as const)(
  "a save in %s is refused while the time an editing turn lasts is broken",
  async (collection) => {
    const { recordLoadedSave, refuseStaleSave } = await loadWithLimits(
      [["save.editLockSeconds", 0]],
      () => import("../../../../apps/admin/src/cms/tenancy/stale-save"),
    );

    const { req, payload } = await fakePayload();
    const savedAt = Date.parse("2026-11-07T21:06:00.000Z");

    const turnThatLooksOver = {
      actor: HIDDEN_PAGE,
      generation: 0,
      lock: HIDDEN_PAGE,
      session: HIDDEN_PAGE,
      until: Date.now(),
    };

    const execute = vi.fn(async () => ({
      rows: [
        {
          id: LATEST_PAGE,
          saved_at: savedAt,
          slug: "",
          parent_page_id: null,
          data: turnThatLooksOver,
          lease: null,
          holder: null,
          held_at: null,
          holder_email: null,
          actor_email: null,
        },
      ],
    }));

    Reflect.set(payload, "db", {
      drizzle: { execute },
      sessions: { save: { db: { execute } } },
    });
    req.transactionID = "save";
    req.headers.set(
      "x-asym-web-studio-loaded-at",
      new Date(savedAt).toISOString(),
    );

    const { config } = payload.collections.pages ?? {};

    if (!config) {
      throw new Error("Missing the page collection.");
    }

    const { context } = req;

    const args = {
      collection: { config },
      data: {},
      id: LATEST_PAGE,
      req,
      where: {},
    };

    const opened = {
      args,
      collection: config,
      context,
      operation: "update" as const,
      req,
    };

    await recordLoadedSave(opened);

    const document = { id: LATEST_PAGE, slug: "" };

    await expect(
      refuseStaleSave(collection)({
        collection: config,
        context,
        data: {},
        operation: "update",
        originalDoc: document,
        req,
      }),
    ).rejects.toThrow("save.editLockSeconds");
  },
);

test.each(["pages", "navigation", "forms"] as const)(
  "deleting in %s is refused while the time an editing turn lasts is broken",
  async (collection) => {
    const { refuseEditedDelete } = await loadWithLimits(
      [["save.editLockSeconds", 0]],
      () => import("../../../../apps/admin/src/cms/tenancy/stale-save"),
    );

    const { req, payload } = await fakePayload();
    const { config } = payload.collections.pages ?? {};

    if (!config) {
      throw new Error("Missing the page collection.");
    }

    const execute = vi.fn(async () => ({ rows: [] }));

    Reflect.set(payload, "db", {
      drizzle: { execute },
      sessions: { save: { db: { execute } } },
    });
    req.transactionID = "save";

    await expect(
      refuseEditedDelete(collection)({
        collection: config,
        context: req.context,
        id: LATEST_PAGE,
        req,
      }),
    ).rejects.toThrow("save.editLockSeconds");
  },
);

test("nobody learns who edits a picture while the time an editing turn lasts is broken, so its file stays", async () => {
  const { webStudioEditingReadEndpoint } = await loadWithLimits(
    [["save.editLockSeconds", 0]],
    () => import("../../../../apps/admin/src/cms/editing-endpoint"),
  );

  const { req } = await fakePayload();
  const asked = new URLSearchParams({ collection: "media", id: LATEST_PAGE });
  Reflect.set(req, "url", `https://admin.local/web-studio/editing?${asked}`);

  await expect(webStudioEditingReadEndpoint.handler(req)).rejects.toThrow(
    "save.editLockSeconds",
  );
});

test("leaving a page still works and deletes no note while the clean-up time is broken", async () => {
  const { lockEditorDeparture } = await loadWithLimits(
    [["save.departureMinutes", 0]],
    () => import("../../../../apps/admin/src/cms/ports/service-port"),
  );

  const { req, payload } = await fakePayload();
  const statements: string[] = [];

  const query = vi.fn(async (statement: string) => {
    statements.push(statement);

    return { rows: [] };
  });

  Reflect.set(payload, "db", { pool: { query }, updateOne: async () => null });

  await lockEditorDeparture(
    req,
    { collection: "pages", id: LATEST_PAGE },
    { page: "editor", order: 1 },
    true,
  );

  expect(statements).toHaveLength(1);
  expect(statements[0]).toMatch(/insert into cms\.payload_kv/i);
});

test("departure cleanup keeps the configured time before removing editor records", async ({
  onTestFinished,
}) => {
  const { lockEditorDeparture } = await loadWithLimits(
    [["save.departureMinutes", 3]],
    () => import("../../../../apps/admin/src/cms/ports/service-port"),
  );

  const { req, payload } = await fakePayload();
  const query = vi.fn(async () => ({ rows: [] }));
  Reflect.set(payload, "db", { pool: { query }, updateOne: async () => null });
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(300_000);
  await lockEditorDeparture(
    req,
    { collection: "pages", id: LATEST_PAGE },
    { page: "editor", order: 1 },
    true,
  );
  expect(query).toHaveBeenCalledWith(expect.stringContaining("DELETE"), [
    "left-editor:%",
    120_000,
  ]);
});

test("the final check before deleting a page runs with the live read deadline", async ({
  onTestFinished,
}) => {
  const { Pages } = await loadWithLimits(
    [["publish.liveReadTime", 678]],
    () => import("../../../../apps/admin/src/cms/collections/pages"),
  );

  const { req, payload } = await fakePayload({ anonymous: true });

  const collection = payload.config.collections.find(
    ({ slug }) => slug === "pages",
  );

  const check = Pages.hooks?.afterDelete?.[0];

  if (!check || !collection) {
    throw new Error("Missing the page deletion check.");
  }

  const timer = vi.spyOn(globalThis, "setTimeout");
  onTestFinished(() => timer.mockRestore());
  await expect(
    check({
      req,
      collection,
      doc: { id: LATEST_PAGE },
      id: LATEST_PAGE,
      context: {},
    }),
  ).rejects.toMatchObject({ status: 403 });
  expect(timer).toHaveBeenCalledWith(expect.any(Function), 678);
});

test("address searches and repairs reject excess characters before any website lookup", async () => {
  const { addressEndpoints } = await loadWithLimits(
    [
      ["address.searchCharacters", 3],
      ["page.addressCharacters", 4],
    ],
    () => import("../../../../apps/admin/src/cms/address-endpoints"),
  );

  const { payload } = await fakePayload();
  const session = await coreSession({})();
  const refuseWebsite = vi.fn(() => new Response(null, { status: 403 }));

  const { webStudioAddressTargetsEndpoint, webStudioRepairEndpoint } =
    addressEndpoints(
      async () => ({ ...session, refuseWebsite }),
      (body, status) => Response.json(body, { status }),
      () => new Response(null, { status: 503 }),
    );

  const search = async (value: string) =>
    await webStudioAddressTargetsEndpoint.handler(
      await createPayloadRequest({
        payload,
        req: new Request(
          `https://admin.local/targets?siteId=${LATEST_PAGE}&search=${value}`,
        ),
      }),
    );

  const repair = async (path: string) =>
    await webStudioRepairEndpoint.handler(
      await createPayloadRequest({
        payload,
        req: new Request("https://admin.local/repair", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            siteId: LATEST_PAGE,
            path,
            requestKey: HIDDEN_PAGE,
            revision: HIDDEN_PAGE,
            targetReleaseId: null,
          }),
        }),
      }),
    );

  expect((await search("abc")).status).toBe(403);
  expect((await search("abcd")).status).toBe(400);
  expect((await repair("/abcd")).status).toBe(403);
  expect((await repair("/abcde")).status).toBe(400);
  expect(refuseWebsite).toHaveBeenCalledTimes(2);
});
