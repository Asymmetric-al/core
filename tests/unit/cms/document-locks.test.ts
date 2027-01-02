import {
  afterAll,
  afterEach,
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
import {
  LOCKED_DOCUMENTS_SLUG,
  lockAccessInOrganization,
  withOrganizationLocks,
} from "../../../apps/admin/src/cms/document-locks";
import { SAVE_CHECKED_COLLECTIONS } from "../../../apps/admin/src/cms/stale-document";

function page<T>(docs: T[]) {
  return {
    docs,
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: docs.length,
    totalPages: 1,
  };
}

const payload = new BasePayload();
const readEditing = vi.fn(async () => ({ rows: [] }));

beforeAll(async () => {
  const { default: config } =
    await import("../../../apps/admin/payload.config");

  await payload.init({
    config: { ...(await config), telemetry: false },
    disableDBConnect: true,
    disableOnInit: true,
  });
  Object.assign(payload.db, { drizzle: { execute: readEditing } });
});

afterEach(() => {
  vi.restoreAllMocks();
  readEditing.mockClear();
});

afterAll(async () => {
  await payload.destroy();
});

async function editorRequest() {
  const user = {
    id: "editor",
    collection: "principal-links",
    tenantId: "selected",
  };

  return await createPayloadRequest({ payload, user });
}

describe("Web Studio document lock IDs", () => {
  it("limits access to well-formed locks on readable documents", async () => {
    const req = await editorRequest();

    vi.spyOn(payload.db, "find").mockResolvedValue(
      page([
        null,
        { id: "orphan" },
        { document: { relationTo: "pages", value: 17 } },
        { id: "bad", document: { relationTo: "constructor", value: 17 } },
        {
          id: "readable",
          document: { relationTo: "pages", value: { id: 17 } },
        },
        { id: "other", document: { relationTo: "pages", value: "42" } },
      ]),
    );

    const find = vi
      .spyOn(payload, "find")
      .mockResolvedValue(page([{ id: "17" }]));

    await expect(
      lockAccessInOrganization({ req, slug: LOCKED_DOCUMENTS_SLUG }),
    ).resolves.toStrictEqual({ id: { in: ["readable"] } });
    expect(find).toHaveBeenCalledExactlyOnceWith({
      collection: "pages",
      depth: 0,
      limit: 0,
      pagination: false,
      overrideAccess: false,
      req,
      where: {
        and: [{ id: { in: ["17", "42"] } }, { tenant: { equals: "selected" } }],
      },
    });
  });

  it.each([
    { reason: "the result is empty", docs: [] },
    {
      reason: "no lock identifies a document",
      docs: [null, { id: "orphan", document: null }],
    },
  ])("grants no lock access when $reason", async ({ docs }) => {
    const req = await editorRequest();
    vi.spyOn(payload.db, "find").mockResolvedValue(page(docs));
    const find = vi.spyOn(payload, "find");

    await expect(
      lockAccessInOrganization({ req, slug: LOCKED_DOCUMENTS_SLUG }),
    ).resolves.toStrictEqual({ id: { exists: false } });
    expect(find).not.toHaveBeenCalled();
  });

  it.each([
    { requested: 0, returned: "0", allowed: true },
    { requested: "17", returned: 17, allowed: true },
    { requested: 17, returned: "017", allowed: false },
    { requested: "17", returned: "18", allowed: false },
    { requested: "17", returned: null, allowed: false },
  ])(
    "checks $requested against the readable document $returned in the selected organization",
    async ({ requested, returned, allowed }) => {
      const req = await editorRequest();

      const find = vi
        .spyOn(req.payload, "find")
        .mockResolvedValue(page(returned === null ? [] : [{ id: returned }]));

      const input = {
        req,
        collectionSlug: "pages",
        id: requested,
        returnLockStatus: true,
        updateLastEdited: true,
      };

      const readState = withOrganizationLocks(
        async (args: typeof input) => args,
      );

      await expect(readState(input)).resolves.toStrictEqual({
        ...input,
        returnLockStatus: false,
        updateLastEdited: false,
      });
      expect(readEditing).toHaveBeenCalledTimes(allowed ? 1 : 0);
      expect(find).toHaveBeenCalledExactlyOnceWith({
        collection: "pages",
        depth: 0,
        limit: 0,
        pagination: false,
        overrideAccess: false,
        req,
        where: {
          and: [
            { id: { in: [requested] } },
            { tenant: { equals: "selected" } },
          ],
        },
      });
    },
  );
});

describe("Payload's own question for a newer version", () => {
  const isAsked = async (collectionSlug: string, returnLockStatus: boolean) => {
    vi.spyOn(payload, "find").mockResolvedValue(page([{ id: "17" }]));

    const readState = withOrganizationLocks(
      async (args: {
        req: Awaited<ReturnType<typeof editorRequest>>;
        checkForStaleData: boolean;
        collectionSlug: string;
        id: string;
        returnLockStatus: boolean;
      }) => ({ asks: args.checkForStaleData }),
    );

    const { asks } = await readState({
      req: await editorRequest(),
      checkForStaleData: true,
      collectionSlug,
      id: "17",
      returnLockStatus,
    });

    return asks;
  };

  it.each(SAVE_CHECKED_COLLECTIONS)(
    "is never asked for %s, where the Studio names a newer version itself",
    async (collection) => {
      await expect(isAsked(collection, true)).resolves.toBe(false);
      await expect(isAsked(collection, false)).resolves.toBe(false);
    },
  );

  it("is still asked everywhere else", async () => {
    await expect(isAsked("site-presentations", true)).resolves.toBe(true);
    await expect(isAsked("site-presentations", false)).resolves.toBe(true);
  });
});
