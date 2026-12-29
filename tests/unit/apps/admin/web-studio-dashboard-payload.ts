import { vi } from "vitest";
import { z } from "zod";

import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import {
  BasePayload,
  buildConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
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

export const LATEST_PAGE = "5a111111-1111-4111-8111-111111111111";

const idFilter = z.object({
  id: z.object({
    in: z.array(z.string()).optional(),
    not_in: z.array(z.string()).optional(),
  }),
});

type Standing = "shown" | "giving_off" | "not_shown" | "unchecked";

export const TENANT = "00000000-0000-4000-8000-0000000000aa";

const WEBSITE = "00000000-0000-4000-8000-0000000000ab";

const SERVER_ROWS = 1000;

type TakenDown = {
  kind?: "page" | "navigation";
  id: string;
  at: string;
  safetyHoldLifted: boolean;
};

export function coreSession(
  live: Record<string, Standing> | "down",
  takenDown?: { rows: TakenDown[] } | "down",
  liveCount?: number,
  withdrawn: readonly string[] | "down" = [],
) {
  const pages = live === "down" ? [] : Object.entries(live);

  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const status = searchParams.get("status");

    if (
      (pathname === "/rest/v1/site_release_heads" ||
        pathname === "/rest/v1/rpc/site_pages_withdrawn_for_safety") &&
      searchParams.get("site_id") !== `eq.${WEBSITE}`
    ) {
      return Response.json({ message: "wrong website" }, { status: 400 });
    }

    if (
      live === "down" ||
      (status === "eq.withdrawn" && withdrawn === "down")
    ) {
      return Response.json({ message: "down" }, { status: 500 });
    }

    if (
      pathname === "/rest/v1/site_release_heads" &&
      status === "eq.withdrawn"
    ) {
      const from = Number(searchParams.get("offset") ?? 0);

      return Response.json(
        Array.from(withdrawn, (id) => ({ doc_id: id })).slice(from),
        {
          headers: {
            "content-range": `${from}-${withdrawn.length}/${withdrawn.length}`,
          },
        },
      );
    }

    if (pathname === "/rest/v1/site_release_heads" && status === "eq.live") {
      return Response.json(
        pages.map(([id]) => ({ doc_id: id, release_id: id })),
        {
          headers: {
            "content-range": `0-${pages.length}/${liveCount ?? pages.length}`,
          },
        },
      );
    }

    if (pathname === "/rest/v1/rpc/web_studio_release_standing") {
      return Response.json(
        pages.flatMap(([id, standing]) =>
          standing === "unchecked"
            ? []
            : [
                {
                  release_id: id,
                  served: standing !== "not_shown",
                  fund_unavailable: standing === "giving_off",
                  giving_list_empty: false,
                  subject_giving_off: false,
                },
              ],
        ),
      );
    }

    if (pathname === "/rest/v1/rpc/site_pages_withdrawn_for_safety") {
      if (takenDown === "down") {
        return Response.json({ message: "down" }, { status: 500 });
      }

      const from = Number(searchParams.get("offset") ?? 0);
      const rows = (takenDown?.rows ?? []).slice(from, from + SERVER_ROWS);

      return Response.json(
        rows.map(({ kind = "page", id, at, safetyHoldLifted }) => ({
          doc_kind: kind,
          doc_id: id,
          site_id: WEBSITE,
          locale: "en",
          withdrawn_at: at,
          safety_hold_lifted: safetyHoldLifted,
        })),
      );
    }

    throw new Error(`Unexpected request: ${pathname}`);
  });

  return async () => ({ client, tenantId: TENANT });
}

export async function fakePayload({
  anonymous = false,
  siteId = WEBSITE,
  failCountFor,
  failEditorsOnlyCount = false,
  failRecentFor = [],
  deleted = [],
}: {
  anonymous?: boolean;
  siteId?: string | null;
  failCountFor?: string;
  failEditorsOnlyCount?: boolean;
  failRecentFor?: string[] | "all";
  deleted?: string[];
} = {}) {
  const payload = new BasePayload();
  payload.config = await dashboardConfig();
  payload.logger = getLogger();

  for (const collection of payload.config.collections) {
    payload.collections[collection.slug] = { config: collection };
  }

  const editor = {
    id: "editor",
    siteId,
    collection: "principal-links",
    tenantId: TENANT,
    assignmentId: "assignment",
    staffRole: "development",
  };

  const req = await createPayloadRequest({
    payload,
    user: anonymous ? null : editor,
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

      const total =
        collections.find(({ slug }) => collection === slug)?.total ?? 0;

      if (!where?.and) {
        return { totalDocs: total };
      }

      if (failEditorsOnlyCount) {
        throw new Error("editors-only count down");
      }

      return {
        totalDocs:
          total - (idFilter.parse(where.and[0]).id.not_in?.length ?? 0),
      };
    });

  const find = vi
    .spyOn(payload, "find")
    .mockImplementation(async ({ collection, limit, where }) => {
      if (where?.and) {
        const ids = (idFilter.parse(where.and[0]).id.in ?? []).filter(
          (id) => !deleted.includes(id),
        );

        return {
          ...page(
            ids.slice(0, limit).map((id) => ({
              id,
              [collection === "pages" ? "title" : "label"]:
                `${collection === "pages" ? "Page" : "Menu"} ${id.slice(0, 2)}`,
              updatedAt: "2026-11-07T21:06:00.000Z",
              _status: "published",
            })),
          ),
          totalDocs: ids.length,
        };
      }

      if (failRecentFor === "all" || failRecentFor.includes(collection)) {
        throw new Error("recent documents unavailable");
      }

      const entry = collections.find(({ slug }) => collection === slug);

      if (!entry) {
        return page([]);
      }

      return page([
        {
          id: collection === "pages" ? LATEST_PAGE : `${collection}-1`,
          [entry.title]: `Latest ${collection}`,
          updatedAt: entry.updatedAt,
          _status: collection === "pages" ? "draft" : undefined,
        },
      ]);
    });

  return {
    payload,
    req,
    count,
    find,
    error,
    emptyPage: page([]),
  };
}

export async function dashboardRequest() {
  const { req, find } = await fakePayload();
  find.mockResolvedValue(page([]));

  return req;
}
