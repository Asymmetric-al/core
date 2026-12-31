import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";

const payload = new BasePayload();
const collection = "payload-preferences";
const tenantId = "00000000-0000-4000-8000-0000000000a1";
const first = "00000000-0000-4000-8000-0000000000a2";
const second = "00000000-0000-4000-8000-0000000000a3";

beforeAll(async () => {
  const { default: config } =
    await import("../../../apps/admin/payload.config");

  await payload.init({
    config: { ...(await config), telemetry: false },
    disableDBConnect: true,
    disableOnInit: true,
  });
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await payload.destroy();
});

async function editorRequest(siteId: string) {
  const user = {
    id: "00000000-0000-4000-8000-0000000000e1",
    collection: "principal-links",
    assignmentId: "00000000-0000-4000-8000-0000000000e2",
    staffRole: "development",
    isTenantAdmin: false,
    tenantId,
    siteId,
  };

  return await createPayloadRequest({ payload, user });
}

function preferenceEndpoint(method: "get" | "post") {
  const registered = payload.collections[collection];
  assert.isDefined(registered);
  const { endpoints } = registered.config;

  if (endpoints === false) {
    throw new Error("Missing preference endpoints");
  }

  const endpoint = endpoints.find(
    (entry) => entry.path === "/:key" && entry.method === method,
  );

  assert.isDefined(endpoint);

  return endpoint.handler;
}

function observeFind() {
  return vi.spyOn(payload.db, "find").mockResolvedValue({
    docs: [],
    hasNextPage: false,
    hasPrevPage: false,
    limit: 1,
    pagingCounter: 1,
    totalDocs: 0,
    totalPages: 1,
  });
}

describe("the same editor's Studio activity on two websites", () => {
  it.each(["pinned-documents", "recently-viewed"])(
    "keeps %s separate on both the raw route and the dashboard",
    async (key) => {
      const find = observeFind();

      const upsert = vi
        .spyOn(payload.db, "upsert")
        .mockResolvedValue({ id: first });

      const post = preferenceEndpoint("post");
      const get = preferenceEndpoint("get");

      for (const siteId of [first, second]) {
        const req = await editorRequest(siteId);
        req.routeParams = { key };
        req.json = async () => ({ value: { items: [] } });
        await post(req);
        const stored = upsert.mock.lastCall?.[0].data.key;
        expect(stored).toContain(siteId);
        expect(stored).toContain(key);
        req.routeParams = { key };
        await get(req);
        expect(JSON.stringify(find.mock.lastCall?.[0].where)).toContain(stored);

        await payload.find({
          collection,
          req,
          user: req.user,
          overrideAccess: false,
          depth: 0,
          where: {
            and: [
              { "user.value": { equals: req.user?.id } },
              { key: { equals: key } },
            ],
          },
        });
        const where = JSON.stringify(find.mock.lastCall?.[0].where);
        expect(where).toContain(JSON.stringify({ equals: stored }));
        expect(where).not.toContain(siteId === first ? second : first);
      }
    },
  );

  it("does not let a preference name select another website", async () => {
    const find = observeFind();
    const get = preferenceEndpoint("get");
    const req = await editorRequest(second);
    req.routeParams = {
      key: `ws-activity.${tenantId}.${first}.recently-viewed`,
    };
    const answer = await get(req);
    expect(answer.status).toBe(404);
    expect(find).not.toHaveBeenCalled();
  });

  it("keeps other personal settings under their current key", async () => {
    const find = observeFind();
    const req = await editorRequest(first);
    req.routeParams = { key: "nav" };
    await preferenceEndpoint("get")(req);
    expect(JSON.stringify(find.mock.lastCall?.[0].where)).toContain(
      '"key":{"equals":"nav"}',
    );
  });

  it("records a first recently-viewed entry on create and still blocks cross-website updates", async () => {
    const create = vi
      .spyOn(payload.db, "create")
      .mockImplementation(async ({ data }) => ({ id: first, ...data }));

    const req = await editorRequest(first);
    const { user } = req;
    assert(user, "editor request has a user");

    await payload.create({
      collection,
      data: {
        key: "recently-viewed",
        user: { relationTo: "principal-links", value: user.id },
        value: { items: [{ id: second, collectionSlug: "pages" }] },
      },
      depth: 0,
      disableTransaction: true,
      overrideAccess: true,
      user,
    });

    expect(create.mock.lastCall?.[0].data.key).toBe(
      `ws-activity.${tenantId}.${first}.recently-viewed`,
    );

    const foreignPreference = {
      id: first,
      key: `ws-activity.${tenantId}.${second}.recently-viewed`,
      user: { relationTo: "principal-links", value: user.id },
      value: { items: [] },
    };

    vi.spyOn(payload.db, "findOne").mockResolvedValue(foreignPreference);

    const update = vi
      .spyOn(payload.db, "updateOne")
      .mockResolvedValue({ id: first });

    await expect(
      payload.update({
        id: first,
        collection,
        data: {
          key: "recently-viewed",
          user: { relationTo: "principal-links", value: user.id },
          value: { items: [] },
        },
        depth: 0,
        disableTransaction: true,
        overrideAccess: true,
        user,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(update).not.toHaveBeenCalled();
  });
});
