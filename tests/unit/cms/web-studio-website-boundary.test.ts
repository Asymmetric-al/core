import { randomUUID } from "node:crypto";

import { assert, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import { beforeValidate } from "../../../apps/admin/node_modules/payload/dist/fields/hooks/beforeValidate/index.js";
import { requireEditingActor } from "../../../apps/admin/src/cms/ports/actor-port";
import { withFolderCommandContext } from "../../../apps/admin/src/cms/folders/command-token";

const tenantId = randomUUID();
const first = randomUUID();
const second = randomUUID();

const editor = {
  id: randomUUID(),
  collection: "principal-links",
  tenantId,
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

const payload = new BasePayload();

beforeAll(async () => {
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  payload.logger = getLogger();
  vi.spyOn(payload, "find").mockResolvedValue({
    docs: [first, second].map((id) => ({ id, tenant: tenantId })),
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: 2,
    totalPages: 1,
  });
});

function asEditor(siteId: string | null) {
  const user = { ...editor, siteId };

  return createPayloadRequest({ payload, user });
}

function collectionOf(slug: string) {
  const config = payload.config.collections.find((item) => item.slug === slug);
  assert.isDefined(config);

  return config;
}

describe.each(["pages", "navigation", "forms"])(
  "website access for %s",
  (slug) => {
    it.each(["read", "update", "delete"] as const)(
      "limits %s to records of the selected website in this organization",
      async (operation) => {
        const access = collectionOf(slug).access[operation];
        const req = await asEditor(second);

        const matching = await access({ req, slug });
        const empty = await access({ req: await asEditor(null), slug });

        expect(matching).toEqual({
          and: [{ tenant: { equals: tenantId } }, { site: { equals: second } }],
        });
        expect(empty).toEqual({
          and: [{ tenant: { equals: tenantId } }, { site: { exists: false } }],
        });
      },
    );

    it("defaults to the selected website even when there are two", async () => {
      const req = await asEditor(second);

      const data = await beforeValidate({
        collection: collectionOf(slug),
        context: req.context,
        data: { tenant: tenantId },
        doc: {},
        global: null,
        operation: "create",
        overrideAccess: false,
        req,
      });

      expect(data).toMatchObject({ site: second });
    });

    it("rejects a new document for a different website before writing", async () => {
      const req = await asEditor(first);
      const collection = collectionOf(slug);
      const protect = collection.hooks.beforeValidate[0];
      assert.isDefined(protect);

      const create = async () => {
        await protect({
          collection,
          context: req.context,
          data: { tenant: tenantId, site: second },
          operation: "create",
          req,
        });
      };

      await expect(create()).rejects.toMatchObject({
        data: { errors: [{ path: "site" }] },
      });
    });
  },
);

describe.each(["library-folders", "library-placements"])(
  "website access for %s",
  (slug) => {
    it.each(["read", "update", "delete"] as const)(
      "limits %s in a folder command to the selected website",
      async (operation) => {
        const access = collectionOf(slug).access[operation];

        const inCommand = async (siteId: string | null) => {
          const req = await asEditor(siteId);

          return await withFolderCommandContext(
            req,
            requireEditingActor(req),
            async () => await access({ req, slug }),
          );
        };

        await expect(inCommand(second)).resolves.toEqual({
          and: [{ tenant: { equals: tenantId } }, { site: { equals: second } }],
        });
        await expect(inCommand(null)).resolves.toEqual({
          and: [{ tenant: { equals: tenantId } }, { site: { exists: false } }],
        });

        const outsideCommand = async () =>
          await access({ req: await asEditor(second), slug });

        await expect(outsideCommand()).resolves.toBe(false);
      },
    );

    it("rejects a new record for a different website before writing", async () => {
      const req = await asEditor(first);
      const collection = collectionOf(slug);
      const protect = collection.hooks.beforeValidate[0];
      assert.isDefined(protect);

      const create = async (site: string) => {
        const data = { tenant: tenantId, site };

        await protect({
          collection,
          context: req.context,
          data,
          operation: "create",
          req,
        });
      };

      await expect(create(second)).rejects.toMatchObject({
        data: { errors: [{ path: "site" }] },
      });
      await expect(create(first)).resolves.toBeUndefined();
    });
  },
);

test("shows the page order of the selected website only", async () => {
  const { access } = collectionOf("page-orders");

  await expect(
    access.read({ req: await asEditor(second), slug: "page-orders" }),
  ).resolves.toEqual({
    and: [{ tenant: { equals: tenantId } }, { site: { equals: second } }],
  });
  await expect(
    access.read({ req: await asEditor(null), slug: "page-orders" }),
  ).resolves.toEqual({
    and: [{ tenant: { equals: tenantId } }, { site: { exists: false } }],
  });
});

test("keeps the organization's pictures available on both websites", async () => {
  const media = collectionOf("media");

  for (const id of [first, second, null]) {
    const req = await asEditor(id);
    const allowed = await media.access.read({ req, slug: "media" });
    expect(allowed).toEqual({
      tenant: { equals: tenantId },
    });
  }
});

test("keeps a menu on its original website, even if the new website belongs to the same organization", async () => {
  const req = await asEditor(second);
  const collection = collectionOf("navigation");
  const guard = collection.hooks.beforeChange[0];
  assert.isDefined(guard);

  const update = async (site: string) => {
    await guard({
      collection,
      context: req.context,
      data: { site },
      operation: "update",
      originalDoc: {
        id: randomUUID(),
        tenant: tenantId,
        site: { id: first },
        items: [{ label: "Home", href: "https://example.org" }],
      },
      req,
    });
  };

  await expect(update(second)).rejects.toMatchObject({
    data: { errors: [{ path: "site" }] },
  });
});
