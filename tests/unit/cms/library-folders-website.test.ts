import { randomUUID } from "node:crypto";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import { MAX_BULK_MOVE_ITEMS } from "../../../apps/admin/src/cms/folders/name-rules";
import { pagesBaseFilter } from "../../../apps/admin/src/cms/folders/base-filter";
import { createFoldersEndpoints } from "../../../apps/admin/src/cms/folders/endpoints";
import {
  executeFolderCommand,
  readFoldersState,
} from "../../../apps/admin/src/cms/folders/service";

const tenantId = randomUUID();
const first = randomUUID();
const second = randomUUID();
const folderId = randomUUID();
const filedPage = randomUUID();

const editor = {
  id: randomUUID(),
  collection: "principal-links",
  tenantId,
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

const payload = new BasePayload();

const query = vi.fn(
  async (statement: string, params: readonly (string | null)[]) => {
    if (statement.includes("from cms.site_presentations")) {
      return { rows: [{ id: params[0] }] };
    }

    if (statement.includes("from cms.library_folders")) {
      const site = params[2];

      return {
        rows:
          site === undefined || site === second
            ? [{ id: folderId, site_id: second }]
            : [],
      };
    }

    return { rows: [{ page_id: filedPage }] };
  },
);

beforeAll(async () => {
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  payload.logger = getLogger();
  Reflect.set(payload, "db", {
    pool: { query },
    beginTransaction: () => Promise.resolve("read"),
    rollbackTransaction: () => Promise.resolve(),
    sessions: {
      read: { db: { execute: () => Promise.resolve({ rows: [] }) } },
    },
  });
});

beforeEach(() => {
  query.mockClear();
  vi.spyOn(payload, "find").mockImplementation(async ({ collection }) => ({
    docs:
      collection === "site-presentations"
        ? [first, second].map((id, index) => ({
            id,
            tenant: tenantId,
            createdAt: `2026-01-0${index + 1}T00:00:00.000Z`,
          }))
        : [],
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: 2,
    totalPages: 1,
  }));
});

type Website = { siteId?: string | null };

type FolderRequest = Record<string, string | number | null>;

async function requestFor(
  website: Website,
  address: string,
  body?: FolderRequest,
) {
  return await createPayloadRequest({
    payload,
    user: { ...editor, ...website },
    req: new Request(`https://admin.local/web-studio${address}`, {
      ...(body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    }),
  });
}

async function filterFor(website: Website, search: Record<string, string>) {
  const req = await requestFor(website, "/collections/pages");
  req.query = search;

  return await pagesBaseFilter({ limit: 10, page: 1, req, sort: "title" });
}

async function openFolders(website: Website, search = "") {
  const { webStudioFoldersReadEndpoint: endpoint } = createFoldersEndpoints({
    read: readFoldersState,
    execute: executeFolderCommand,
  });

  return await endpoint.handler(
    await requestFor(website, `/api/web-studio/folders${search}`),
  );
}

describe("opening the folders", () => {
  it("refuses more than one request of distinct page IDs before reading the website", async () => {
    const ids = Array.from({ length: MAX_BULK_MOVE_ITEMS }, () => randomUUID());

    const reply = await openFolders(
      { siteId: second },
      `?siteId=${second}&pageId=${filedPage}&pageIds=${ids.join(",")}`,
    );

    expect(reply.status).toBe(400);
    await expect(reply.json()).resolves.toMatchObject({
      error: `Ask for up to ${MAX_BULK_MOVE_ITEMS} pages at a time.`,
    });
    expect(payload.find).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("counts a repeated page ID once and skips invalid IDs", async () => {
    const ids = Array.from({ length: MAX_BULK_MOVE_ITEMS - 1 }, () =>
      randomUUID(),
    );

    const reply = await openFolders(
      { siteId: second },
      `?pageId=${filedPage}&pageIds=${ids.join(",")},${filedPage.toUpperCase()},invalid`,
    );

    expect(reply.status).toBe(200);
  });

  it("opens the selected website without being asked for it, not the oldest", async () => {
    const reply = await openFolders({ siteId: second });

    expect(reply.status).toBe(200);
    await expect(reply.json()).resolves.toMatchObject({ siteId: second });
  });

  it("answers for another website as for one that does not exist", async () => {
    const other = await openFolders({ siteId: second }, `?siteId=${first}`);

    const missing = await openFolders(
      { siteId: second },
      `?siteId=${randomUUID()}`,
    );

    expect(other.status).toBe(404);
    expect(missing.status).toBe(404);
    await expect(other.json()).resolves.toEqual(await missing.json());
  });

  it("shows no folder until a website is selected", async () => {
    const reply = await openFolders({ siteId: null });

    await expect(reply.json()).resolves.toEqual({
      siteId: null,
      generation: null,
      folders: [],
      placements: {},
    });

    const asked = await openFolders({ siteId: null }, `?siteId=${first}`);

    expect(asked.status).toBe(404);
  });

  it("opens the oldest or the requested website for an editor without a website choice", async () => {
    const oldest = await openFolders({});
    const asked = await openFolders({}, `?siteId=${second}`);

    await expect(oldest.json()).resolves.toMatchObject({ siteId: first });
    await expect(asked.json()).resolves.toMatchObject({ siteId: second });
  });
});

describe("changing the folders", () => {
  const command = {
    action: "create",
    expectedGeneration: randomUUID(),
    requestKey: randomUUID(),
    name: "Campaigns",
    parentId: null,
  };

  const oldRename = {
    action: "rename",
    siteId: second,
    folderId,
    requestKey: randomUUID(),
    expectedRevision: 1,
    name: "New name",
  };

  async function refusedCommand(body: FolderRequest) {
    const execute = vi.fn<typeof executeFolderCommand>();

    const { webStudioFoldersCommandEndpoint: endpoint } =
      createFoldersEndpoints({ read: readFoldersState, execute });

    const reply = await endpoint.handler(
      await requestFor({ siteId: second }, "/api/web-studio/folders", body),
    );

    expect(execute).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();

    return reply;
  }

  const oldRemove = {
    action: "remove",
    siteId: second,
    folderId,
    requestKey: randomUUID(),
    expectedRevision: 1,
    expectedConsequenceDigest: "a".repeat(64),
  };

  it.each([oldRename, oldRemove])(
    "asks an older page to reload without applying $action",
    async (request) => {
      const reply = await refusedCommand(request);

      expect(reply.status).toBe(409);
      await expect(reply.json()).resolves.toEqual({
        code: "reload_required",
        error: "Web Studio was updated. Reload this page and try again.",
        reload: true,
      });
    },
  );

  const invalidChanges: FolderRequest[] = [
    { action: "unknown" },
    { expectedRevision: 0 },
    { name: null },
    { extra: "field" },
    { expectedGeneration: null },
    { expectedGeneration: "invalid" },
  ];

  it.each(invalidChanges)(
    "rejects other invalid folder commands without offering a reload (%j)",
    async (changes) => {
      const reply = await refusedCommand({ ...oldRename, ...changes });

      expect(reply.status).toBe(400);
      await expect(reply.json()).resolves.toEqual({
        code: "invalid_request",
        error: "Invalid folder request.",
      });
    },
  );

  it("keeps a website mismatch separate from a missing generation", async () => {
    const reply = await refusedCommand({ ...oldRename, siteId: first });

    expect(reply.headers.get("x-asym-web-studio-refusal")).toBe(
      "site_mismatch",
    );
  });

  it.each([second, null])(
    "refuses a command for another website before any read or write",
    async (siteId) => {
      const execute = vi.fn<typeof executeFolderCommand>();

      const { webStudioFoldersCommandEndpoint: endpoint } =
        createFoldersEndpoints({ read: readFoldersState, execute });

      const reply = await endpoint.handler(
        await requestFor({ siteId }, "/api/web-studio/folders", {
          ...command,
          siteId: first,
        }),
      );

      expect(reply.status).toBe(409);
      expect(reply.headers.get("x-asym-web-studio-refusal")).toBe(
        "site_mismatch",
      );
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it.each([{ siteId: second }, {}])(
    "runs a command for the selected website or without a website choice",
    async (website) => {
      const execute = vi.fn<typeof executeFolderCommand>(async () => ({
        status: 200,
        body: { ok: true },
      }));

      const { webStudioFoldersCommandEndpoint: endpoint } =
        createFoldersEndpoints({ read: readFoldersState, execute });

      const reply = await endpoint.handler(
        await requestFor(website, "/api/web-studio/folders", {
          ...command,
          siteId: second,
        }),
      );

      expect(reply.status).toBe(200);
      expect(execute).toHaveBeenCalledOnce();
      expect(execute.mock.calls[0]?.[1]).toMatchObject({ siteId: second });
    },
  );
});

describe("the page list of a folder", () => {
  const SECOND = { site: { equals: second } };
  const ORDINARY = { family: { in: ["standard", "article"] } };

  const folderOfSecond = {
    and: [SECOND, ORDINARY, { id: { in: [filedPage] } }],
  };

  it("looks for the folder on the selected website", async () => {
    await expect(
      filterFor({ siteId: second }, { folder: folderId }),
    ).resolves.toEqual(folderOfSecond);
    await expect(
      filterFor({ siteId: first }, { folder: folderId }),
    ).resolves.toBeNull();
  });

  it("counts unfiled pages on the selected website only", async () => {
    await expect(
      filterFor({ siteId: second }, { folder: "unfiled" }),
    ).resolves.toEqual({
      and: [ORDINARY, SECOND, { id: { not_in: [filedPage] } }],
    });
  });

  it.each([
    [{ siteId: second }, { folder: folderId, site: first }],
    [{ siteId: null }, { folder: folderId, site: second }],
    [{ siteId: null }, { folder: "unfiled" }],
  ])(
    "ignores the folder in an address of another website and reads nothing for it (%j)",
    async (website, search) => {
      await expect(filterFor(website, search)).resolves.toBeNull();
      expect(query).not.toHaveBeenCalled();
    },
  );

  it("finds a folder by its address alone for an editor without a website choice", async () => {
    await expect(filterFor({}, { folder: folderId })).resolves.toEqual(
      folderOfSecond,
    );
  });
});
