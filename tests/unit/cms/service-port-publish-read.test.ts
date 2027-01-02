import { describe, expect, it, vi } from "vitest";

import { readPublishDocuments } from "../../../apps/admin/src/cms/ports/service-port";

const TENANT = "0b3e7c1a-5f2d-4e8a-9c6b-1d2e3f4a5b6c";
const OTHER_TENANT = "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d";
const SITE = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const OTHER_SITE = "9f8e7d6c-5b4a-4321-8fed-cba987654321";
const PAGE = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a";
const PAGE_VERSION = "3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b";
const NAVIGATION = "4f5a6b7c-8d9e-4f0a-9b2c-3d4e5f6a7b8c";
const UPDATED_AT = "2026-12-01T10:00:00.000Z";

type PublishStore = Parameters<typeof readPublishDocuments>[0];

type Stored = { tenant: string; site: unknown };

function unread(): never {
  throw new Error("readPublishDocuments does not call this method");
}

function fakePayload({
  page,
  navigation,
  pictures = [],
}: {
  page: Stored;
  navigation: Stored;
  pictures?: { id: string; alt: string }[];
}) {
  const payload: PublishStore = {
    find: unread,
    findByID: unread,
    findVersionByID: unread,
    findVersions: unread,
    create: unread,
    update: unread,
    delete: unread,
  };

  const pageVersion = {
    id: PAGE_VERSION,
    parent: PAGE,
    latest: true,
    createdAt: UPDATED_AT,
    updatedAt: UPDATED_AT,
    version: { id: PAGE, slug: "home", ...page },
  };

  vi.spyOn(payload, "find").mockImplementation(async ({ collection }) => {
    const media = collection === "media" ? pictures : [];

    const docs =
      collection === "navigation"
        ? [{ id: NAVIGATION, updatedAt: UPDATED_AT, ...navigation }]
        : media;

    return {
      docs,
      hasNextPage: false,
      hasPrevPage: false,
      limit: 10,
      pagingCounter: 1,
      totalDocs: docs.length,
      totalPages: 1,
    };
  });
  vi.spyOn(payload, "findVersionByID").mockResolvedValue(pageVersion);
  vi.spyOn(payload, "findVersions").mockResolvedValue({
    docs: [pageVersion],
    hasNextPage: false,
    hasPrevPage: false,
    limit: 1,
    pagingCounter: 1,
    totalDocs: 1,
    totalPages: 1,
  });

  return payload;
}

function read(payload: PublishStore) {
  return readPublishDocuments(payload, {
    tenantId: TENANT.toUpperCase(),
    siteId: SITE,
    page: { docId: PAGE, versionId: PAGE_VERSION },
    navigation: { docId: NAVIGATION, updatedAt: UPDATED_AT },
  });
}

const home = { tenant: TENANT, site: { id: SITE.toUpperCase() } };

describe("the publish read keeps to the publishing organization's Site", () => {
  it("does not scan the picture library to publish a menu alone", async () => {
    const payload = fakePayload({ page: home, navigation: home });

    const result = await readPublishDocuments(payload, {
      tenantId: TENANT,
      siteId: SITE,
      page: null,
      navigation: { docId: NAVIGATION, updatedAt: UPDATED_AT },
    });

    expect(result.ok).toBe(true);
    expect(payload.find).not.toHaveBeenCalledWith(
      expect.objectContaining({ collection: "media" }),
    );
  });

  it("reads only the requested picture IDs in bounded batches for this tenant", async () => {
    const picture = (i: number) =>
      `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`;

    const ids = Array.from({ length: 101 }, (_, i) => picture(i));

    const payload = fakePayload({
      page: home,
      navigation: home,
      pictures: [{ id: picture(100), alt: "Water pump" }],
    });

    const result = await read(payload);
    expect(payload.find).not.toHaveBeenCalledWith(
      expect.objectContaining({ collection: "media" }),
    );

    if (!result.ok) {
      throw new Error(result.reason);
    }

    await expect(result.readMediaAlt([])).resolves.toEqual(new Map());

    const alts = await result.readMediaAlt([...ids, picture(0)]);
    expect(alts.get(picture(100))).toBe("Water pump");

    const calls = vi
      .mocked(payload.find)
      .mock.calls.map(([options]) => options)
      .filter(({ collection }) => collection === "media");

    expect(calls).toHaveLength(2);

    for (const [index, batch] of [
      ids.slice(0, 100),
      ids.slice(100),
    ].entries()) {
      expect(calls[index]).toMatchObject({
        limit: batch.length,
        where: { and: [{ tenant: { equals: TENANT } }, { id: { in: batch } }] },
      });
    }
  });

  it("reads a page and navigation of this organization's Site, the Site given as an id or a populated record", async () => {
    const result = await read(
      fakePayload({ page: home, navigation: { tenant: TENANT, site: SITE } }),
    );

    expect(result.ok).toBe(true);
  });

  it.each([
    ["another organization", { tenant: OTHER_TENANT, site: { id: SITE } }],
    ["another Site", { tenant: TENANT, site: { id: OTHER_SITE } }],
    ["no Site", { tenant: TENANT, site: null }],
  ])("refuses a page version of %s", async (_label, page) => {
    const result = await read(fakePayload({ page, navigation: home }));
    expect(result).toEqual({ ok: false, reason: "page_not_found" });
  });

  it.each([
    ["another organization", { tenant: OTHER_TENANT, site: { id: SITE } }],
    ["another Site", { tenant: TENANT, site: { id: OTHER_SITE } }],
    ["no Site", { tenant: TENANT, site: null }],
  ])("refuses navigation of %s", async (_label, navigation) => {
    const result = await read(fakePayload({ page: home, navigation }));
    expect(result).toEqual({ ok: false, reason: "navigation_not_found" });
  });
});
