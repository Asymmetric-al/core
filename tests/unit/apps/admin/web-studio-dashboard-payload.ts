import { vi } from "vitest";
import { z } from "zod";

import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import {
  BasePayload,
  buildConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../../apps/admin/node_modules/payload/dist/utilities/logger.js";

const collections = [
  {
    slug: "pages",
    title: "title",
    total: 14,
    updatedAt: "2026-11-07T21:06:00.000Z",
  },
  {
    slug: "navigation",
    title: "label",
    total: 1,
    updatedAt: "2026-11-07T22:30:00.000Z",
  },
  {
    slug: "media",
    title: "alt",
    total: 6,
    updatedAt: "2026-11-01T09:00:00.000Z",
  },
];

function dashboardConfig() {
  return buildConfig({
    secret: "",
    db: postgresAdapter({ pool: {} }),
    telemetry: false,
    collections: collections.map(({ slug, title }) => ({
      slug,
      fields: [{ name: title, type: "text" }],
      admin: { useAsTitle: title },
      versions: slug === "pages" ? { drafts: true } : false,
    })),
  });
}

function page<T>(docs: T[]) {
  return {
    docs,
    totalDocs: docs.length,
    totalPages: 1,
    hasNextPage: false,
    hasPrevPage: false,
    page: 1,
    limit: 0,
    pagingCounter: 1,
  };
}

const parentFilter = z.object({
  and: z.array(
    z.object({ parent: z.object({ in: z.array(z.string()) }).optional() }),
  ),
});

export async function fakePayload({
  anonymous = false,
  failCountFor,
  failDraftCountFor,
  publishedParents = [],
  failVersions = false,
  failRecentFor = [],
}: {
  anonymous?: boolean;
  failCountFor?: string;
  failDraftCountFor?: string;
  publishedParents?: string[];
  failVersions?: boolean;
  failRecentFor?: string[] | "all";
} = {}) {
  const payload = new BasePayload();
  payload.config = await dashboardConfig();
  payload.logger = getLogger();

  for (const collection of payload.config.collections) {
    payload.collections[collection.slug] = { config: collection };
  }

  const req = await createPayloadRequest({
    payload,
    user: anonymous ? null : { id: 1, collection: payload.config.admin.user },
  });

  const error = vi
    .spyOn(payload.logger, "error")
    .mockImplementation(() => undefined);

  const count = vi
    .spyOn(payload, "count")
    .mockImplementation(async ({ collection, where }) => {
      if (collection === failCountFor) {
        throw new Error("database down");
      }

      if (where !== undefined && collection === failDraftCountFor) {
        throw new Error("draft count down");
      }

      const entry = collections.find(({ slug }) => collection === slug);

      return { totalDocs: where === undefined ? (entry?.total ?? 0) : 1 };
    });

  const find = vi
    .spyOn(payload, "find")
    .mockImplementation(async ({ collection }) => {
      if (failRecentFor === "all" || failRecentFor.includes(collection)) {
        throw new Error("recent documents unavailable");
      }

      const entry = collections.find(({ slug }) => collection === slug);

      if (!entry) {
        return page([]);
      }

      return page([
        {
          id: `${collection}-1`,
          [entry.title]: `Latest ${collection}`,
          updatedAt: entry.updatedAt,
          _status: collection === "pages" ? "draft" : undefined,
        },
      ]);
    });

  const findVersions = vi
    .spyOn(payload, "findVersions")
    .mockImplementation(async ({ where }) => {
      if (failVersions) {
        throw new Error("versions down");
      }

      const ids =
        parentFilter.parse(where).and.find((clause) => clause.parent)?.parent
          ?.in ?? [];

      return page(
        ids
          .filter((id) => publishedParents.includes(id))
          .map((parent) => ({
            id: `version-${parent}`,
            parent,
            createdAt: "2026-11-07T21:06:00.000Z",
            updatedAt: "2026-11-07T21:06:00.000Z",
            version: { id: parent, _status: "published" },
          })),
      );
    });

  return {
    payload,
    req,
    count,
    find,
    findVersions,
    error,
    emptyPage: page([]),
  };
}

export async function dashboardRequest() {
  const { req, find } = await fakePayload();
  find.mockResolvedValue(page([]));

  return req;
}
