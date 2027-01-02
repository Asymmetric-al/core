import { budgetLimit, requireLimit } from "@asym/lib/cms/capacity-profile";
import {
  readLivePageVisibility,
  readSafetyWithdrawals,
  readWithdrawnPageIds,
} from "@asym/api/cms/publish/page-publication";
import { z } from "zod";

import { isPlainObject, isString } from "../../../../lib/value-guards";
import { readEditingActor } from "../../../cms/access/tenant-context";
import { actorCount, actorFindResult } from "../../../cms/ports/actor-port";
import { payloadFieldValueSchema } from "../../../cms/ports/payload-doc-schema";
import { openCoreSession } from "../../../cms/tenancy/core-session";
import {
  WEB_STUDIO_COLLECTION_CONFIGS,
  WEB_STUDIO_COLLECTIONS,
  WEB_STUDIO_GROUPED_COLLECTIONS,
} from "../collections/config";

import type { JsonBodyObject } from "../../../../lib/value-guards";
import type { WebStudioCollectionSlug } from "../collections/config";
import type { PageVisibility } from "@asym/api/cms/publish/page-publication";
import type { Payload, PayloadRequest, SanitizedPermissions } from "payload";

type DashboardDoc = JsonBodyObject & { id: string | number };

const dashboardDocSchema: z.ZodType<DashboardDoc> = z
  .object({
    id: z.union([z.string(), z.number()]),
  })
  .catchall(payloadFieldValueSchema);

export type WebStudioDashboardCollection = {
  slug: WebStudioCollectionSlug;
  title: string;
  description: string;
  href: string;
  /** Documents the signed-in user can read; null when the count failed. */
  total: number | null;
  editorsOnly: number | null;
  editorsOnlyFailed: boolean;
};

export type WebStudioDashboardRecent = {
  id: string;
  title: string;
  href: string;
  collectionSlug: WebStudioCollectionSlug;
  collectionLabel: string;
  updatedAt: string;
};

export type WebStudioPagesToCheck = {
  items: {
    id: string;
    title: string;
    href: string;
    visibility: "giving_off" | "not_shown";
  }[];
  more: number;
  unchecked: "all" | "some" | "none";
};

export type WebStudioTakenDown = {
  items: {
    id: string;
    title: string;
    href: string;
    collectionSlug: WebStudioCollectionSlug;
    takenDownAt: string;
    safetyHoldLifted: boolean;
  }[];
  more: number;
  failed: boolean;
};

export type WebStudioDashboardData = {
  groups: {
    id: string;
    label: string;
    collections: WebStudioDashboardCollection[];
  }[];
  pagesToCheck: WebStudioPagesToCheck;
  takenDown: WebStudioTakenDown;
  recent: WebStudioDashboardRecent[];
  recentFailedCollections: number;
};

const DASHBOARD_ROWS = budgetLimit("studio.dashboardRows");

type LoadArgs = {
  payload: Pick<Payload, "collections" | "count" | "find" | "logger">;
  req: PayloadRequest;
  permissions: SanitizedPermissions | undefined;
  open?: typeof openCoreSession;
};

type PagePublications = {
  live: Map<string, PageVisibility> | null;
  withdrawn: readonly string[] | null;
};

type Website = {
  siteId: string;
  opened: ReturnType<typeof openCoreSession>;
};

function hasDrafts(
  payload: LoadArgs["payload"],
  slug: WebStudioCollectionSlug,
): boolean {
  const versions = payload.collections[slug]?.config?.versions;

  return isPlainObject(versions) && Boolean(versions.drafts);
}

function reportFailure(
  payload: LoadArgs["payload"],
  read: string,
  cause: unknown,
): void {
  payload.logger.error(
    { err: cause },
    `Web Studio dashboard: the ${read} failed`,
  );
}

async function countOrNull(
  payload: LoadArgs["payload"],
  read: string,
  run: () => Promise<{ totalDocs: number }>,
): Promise<number | null> {
  try {
    return (await run()).totalDocs;
  } catch (error) {
    reportFailure(payload, read, error);

    return null;
  }
}

function documentTitle(doc: DashboardDoc, field: string): string {
  const value = doc[field];

  if (isString(value) && value.trim().length > 0) {
    return value;
  }

  return `Untitled (${String(doc.id)})`;
}

async function readPagePublications(
  payload: LoadArgs["payload"],
  website: Website | null,
): Promise<PagePublications> {
  if (!website) {
    return { live: new Map(), withdrawn: [] };
  }

  try {
    const session = await website.opened;

    if (!session) {
      throw new Error("There is no Core session.");
    }

    const input = {
      tenantId: session.tenantId,
      siteId: website.siteId,
      locale: "en",
    };

    const [live, withdrawn] = await Promise.all([
      readLivePageVisibility(session.client, input),
      readWithdrawnPageIds(session.client, input),
    ]);

    if (!live) {
      throw new Error("Core did not answer which pages are live.");
    }

    if (!withdrawn) {
      reportFailure(
        payload,
        "withdrawn pages read",
        new Error("Core did not answer which pages are withdrawn."),
      );
    }

    return { live, withdrawn };
  } catch (error) {
    reportFailure(payload, "live pages read", error);

    return { live: null, withdrawn: null };
  }
}

async function countEditorsOnlyPages(
  { payload, req }: LoadArgs,
  publications: Promise<PagePublications>,
  total: Promise<number | null>,
): Promise<number | null> {
  const { live, withdrawn } = await publications;

  if (!live || !withdrawn) {
    return null;
  }

  const published = [...new Set([...live.keys(), ...withdrawn])];

  if (published.length === 0) {
    return await total;
  }

  return await countOrNull(payload, "editors-only page count", () =>
    actorCount(req, "pages", { id: { not_in: published } }),
  );
}

async function loadPagesToCheck(
  { payload, req }: LoadArgs,
  publications: Promise<PagePublications>,
): Promise<WebStudioPagesToCheck> {
  const { live: pages } = await publications;

  if (!pages) {
    return { items: [], more: 0, unchecked: "all" };
  }

  const toCheck = new Map<string, "giving_off" | "not_shown">();

  for (const [id, visibility] of pages) {
    if (visibility === "giving_off" || visibility === "not_shown") {
      toCheck.set(id, visibility);
    }
  }

  const uncheckedCount = [...pages.values()].filter(
    (visibility) => visibility === "unchecked",
  ).length;

  let unchecked: WebStudioPagesToCheck["unchecked"] = "none";

  if (uncheckedCount > 0) {
    unchecked = uncheckedCount === pages.size ? "all" : "some";
  }

  if (toCheck.size === 0) {
    return { items: [], more: 0, unchecked };
  }

  try {
    const collection = WEB_STUDIO_COLLECTION_CONFIGS.pages;

    const titleField =
      payload.collections.pages?.config?.admin?.useAsTitle ?? "id";

    const result = await actorFindResult(req, {
      collection: "pages",
      depth: 0,
      draft: true,
      limit: requireLimit("studio.dashboardRows"),
      pagination: true,
      sort: "-updatedAt",
      where: { id: { in: [...toCheck.keys()] } },
    });

    const items = result.docs.flatMap((value) => {
      const doc = dashboardDocSchema.parse(value);
      const id = String(doc.id);
      const visibility = toCheck.get(id.toLowerCase());

      return visibility
        ? [
            {
              id,
              title: documentTitle(doc, titleField),
              href: `${collection.listPath}/${encodeURIComponent(id)}`,
              visibility,
            },
          ]
        : [];
    });

    return { items, more: result.totalDocs - items.length, unchecked };
  } catch (error) {
    reportFailure(payload, "pages to check read", error);

    return { items: [], more: 0, unchecked: "all" };
  }
}

async function loadTakenDown(
  { payload, req }: LoadArgs,
  website: Website | null,
  publications: Promise<PagePublications>,
): Promise<WebStudioTakenDown> {
  if (!website) {
    return { items: [], more: 0, failed: false };
  }

  try {
    const session = await website.opened;

    const documents =
      session &&
      (await readSafetyWithdrawals(session.client, {
        siteId: website.siteId,
        locale: "en",
      }));

    if (!documents) {
      throw new Error("Core did not answer which pages were taken down.");
    }

    const titles = await Promise.all(
      (["pages", "navigation"] as const).map(async (slug) => {
        const ids = documents
          .filter(
            ({ doc_kind }) => (doc_kind === "page") === (slug === "pages"),
          )
          .map(({ doc_id }) => doc_id);

        if (ids.length === 0) {
          return [];
        }

        const titleField =
          payload.collections[slug]?.config?.admin?.useAsTitle ?? "id";

        const result = await actorFindResult(req, {
          collection: slug,
          depth: 0,
          draft: hasDrafts(payload, slug),
          pagination: false,
          select: { [titleField]: true },
          where: { id: { in: ids } },
        });

        return result.docs.map((value) => {
          const doc = dashboardDocSchema.parse(value);
          const id = String(doc.id);

          return [
            id.toLowerCase(),
            {
              id,
              title: documentTitle(doc, titleField),
              href: `${WEB_STUDIO_COLLECTION_CONFIGS[slug].listPath}/${encodeURIComponent(id)}`,
              collectionSlug: slug,
            },
          ] as const;
        });
      }),
    );

    const known = new Map(titles.flat());

    const items = documents
      .flatMap((row) => {
        const document = known.get(row.doc_id.toLowerCase());

        return document
          ? [
              {
                ...document,
                takenDownAt: row.withdrawn_at,
                safetyHoldLifted: row.safety_hold_lifted,
              },
            ]
          : [];
      })
      .sort((a, b) => Number(b.safetyHoldLifted) - Number(a.safetyHoldLifted));

    const listed = items.slice(0, requireLimit("studio.dashboardRows"));

    return {
      items: listed,
      more: items.length - listed.length,
      failed: false,
    };
  } catch (error) {
    if ((await publications).live) {
      reportFailure(payload, "read of pages taken down", error);
    }

    return { items: [], more: 0, failed: true };
  }
}

async function loadRecent({
  payload,
  req,
}: Pick<LoadArgs, "payload" | "req">): Promise<{
  items: WebStudioDashboardRecent[];
  failedCollections: number;
}> {
  const perCollection = await Promise.all(
    WEB_STUDIO_COLLECTIONS.map(async (collection) => {
      const titleField =
        payload.collections[collection.slug]?.config?.admin?.useAsTitle ?? "id";

      try {
        const result = await actorFindResult(req, {
          collection: collection.slug,
          depth: 0,
          draft: hasDrafts(payload, collection.slug),
          limit: requireLimit("studio.dashboardRows"),
          pagination: false,
          sort: "-updatedAt",
        });

        const docs = result.docs.map((doc) => dashboardDocSchema.parse(doc));

        return docs.flatMap((doc) => {
          if (!isString(doc.updatedAt)) {
            return [];
          }

          const id = String(doc.id);

          return [
            {
              id,
              title: documentTitle(doc, titleField),
              href: `${collection.listPath}/${encodeURIComponent(id)}`,
              collectionSlug: collection.slug,
              collectionLabel: collection.titlePlural,
              updatedAt: doc.updatedAt,
            } satisfies WebStudioDashboardRecent,
          ];
        });
      } catch (error) {
        reportFailure(payload, `${collection.slug} recent read`, error);

        return null;
      }
    }),
  );

  return {
    items: perCollection
      .flatMap((items) => items ?? [])
      .sort((first, second) => second.updatedAt.localeCompare(first.updatedAt))
      .slice(0, DASHBOARD_ROWS),
    failedCollections: perCollection.filter((items) => items === null).length,
  };
}

/**
 * Data for the Web Studio home. Every read goes through the Local API as the
 * signed-in user (`overrideAccess: false` with the request), so counts and
 * recent documents follow the same tenant and role rules as the lists.
 */
export async function loadWebStudioDashboardData(
  args: LoadArgs,
): Promise<WebStudioDashboardData> {
  const { payload, req, open = openCoreSession } = args;
  const siteId = readEditingActor(req)?.siteId;
  const website = siteId ? { siteId, opened: open(req) } : null;
  const publications = readPagePublications(payload, website);

  const [groups, recent, pagesToCheck, takenDown] = await Promise.all([
    Promise.all(
      WEB_STUDIO_GROUPED_COLLECTIONS.map(async (group) => ({
        id: group.id,
        label: group.label,
        collections: await Promise.all(
          group.collections.map(async (collection) => {
            const isPages = collection.slug === "pages";

            const totalCount = countOrNull(
              payload,
              `${collection.slug} count`,
              () => actorCount(req, collection.slug),
            );

            const [total, editorsOnly] = await Promise.all([
              totalCount,
              isPages
                ? countEditorsOnlyPages(args, publications, totalCount)
                : null,
            ]);

            return {
              slug: collection.slug,
              title: collection.titlePlural,
              description: collection.description,
              href: collection.listPath,
              total,
              editorsOnly: total === null ? null : editorsOnly,
              editorsOnlyFailed:
                isPages && total !== null && editorsOnly === null,
            } satisfies WebStudioDashboardCollection;
          }),
        ),
      })),
    ),
    loadRecent({ payload, req }),
    loadPagesToCheck(args, publications),
    loadTakenDown(args, website, publications),
  ]);

  return {
    groups,
    pagesToCheck,
    takenDown,
    recent: recent.items,
    recentFailedCollections: recent.failedCollections,
  };
}
