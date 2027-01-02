import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { z } from "zod";
import { readAllPages } from "../../shared/read-all-pages";

import type { PublishReadClient } from "./reads";

type Scope = { tenantId: string; siteId: string; pageId: string };

async function readCompletePages<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>,
  limit?: number,
) {
  let overflow = false;

  const rows = await readAllPages(async (from, to) => {
    const result = await page(
      from,
      limit === undefined ? to : Math.min(to, limit),
    );

    if (!result.data) {
      throw new Error("Incomplete page history");
    }

    if (limit !== undefined && from + result.data.length > limit) {
      overflow = true;

      return { data: [], error: null };
    }

    return result;
  });

  return overflow ? null : rows;
}

const releaseRows = z.array(
  z.object({
    id: z.guid(),
    doc_version_id: z.guid().nullable(),
    doc_updated_at: z.iso.datetime({ offset: true }).nullable(),
    published_at: z.iso.datetime({ offset: true }),
  }),
);

async function readReleases(
  client: PublishReadClient,
  scope: Scope | { tenantId: string; siteId: string; menuId: string },
  keys?: readonly string[] | null,
) {
  const { tenantId, siteId } = scope;
  const kind = "menuId" in scope ? "navigation" : "page";
  const idOfDocument = "menuId" in scope ? scope.menuId : scope.pageId;

  const protectionLimit = budgetLimit("history.protectedVersions");

  const limit =
    keys === undefined
      ? protectionLimit
      : Math.min(budgetLimit("history.releaseRows"), protectionLimit);

  if (!Number.isSafeInteger(limit) || limit < 1) {
    return null;
  }

  const scopedReleases = () =>
    client
      .from("site_releases")
      .select("id, doc_version_id, doc_updated_at, published_at")
      .eq("tenant_id", tenantId)
      .eq("site_id", siteId)
      .eq("doc_kind", kind)
      .eq("doc_id", idOfDocument)
      .eq("locale", "en");

  const [head, releases] = await Promise.all([
    client
      .from("site_release_heads")
      .select("release_id")
      .eq("tenant_id", tenantId)
      .eq("site_id", siteId)
      .eq("doc_kind", kind)
      .eq("doc_id", idOfDocument)
      .eq("locale", "en")
      .eq("status", "live")
      .maybeSingle(),
    keys?.length === 0
      ? []
      : readCompletePages((from, to) => {
          const query = scopedReleases();

          if (keys) {
            query.in(
              kind === "page" ? "doc_version_id" : "doc_updated_at",
              keys,
            );
          }

          return query.order("id").range(from, to);
        }, limit),
  ]);

  const parsed = releaseRows.safeParse(releases);
  const months = budgetLimit("history.publishedMonths");

  if (
    !Number.isSafeInteger(months) ||
    months < 1 ||
    head.error ||
    !parsed.success
  ) {
    return null;
  }

  const liveId = head.data?.release_id;
  let liveOutsideWindow: number | null = null;

  if (liveId && !parsed.data.some((row) => row.id === liveId)) {
    if (!keys) {
      return null;
    }

    const source = await scopedReleases().eq("id", liveId).maybeSingle();
    const row = releaseRows.element.safeParse(source.data);

    if (
      source.error ||
      !row.success ||
      (kind === "page" ? !row.data.doc_version_id : !row.data.doc_updated_at)
    ) {
      return null;
    }

    liveOutsideWindow = Date.parse(
      row.data.doc_updated_at ?? row.data.published_at,
    );
  }

  const publishedThrough = new Map<string, number>();
  const protectedVersions = new Set<string>();
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - months);
  let live: { id: string; savedAt: number } | null = null;

  for (const row of parsed.data) {
    const id =
      kind === "page"
        ? row.doc_version_id
        : row.doc_updated_at && new Date(row.doc_updated_at).toISOString();

    if (!id) {
      return null;
    }

    const savedAt = Date.parse(row.doc_updated_at ?? row.published_at);
    const previous = publishedThrough.get(id);

    if (previous === undefined || savedAt > previous) {
      publishedThrough.set(id, savedAt);
    }

    const isLive = row.id === head.data?.release_id;

    if (isLive) {
      live = { id, savedAt };
    }

    if (isLive || Date.parse(row.published_at) >= since.getTime()) {
      protectedVersions.add(id);
    }
  }

  function labelsFor(id: string, saved: Date) {
    const published = publishedThrough.get(id);

    return {
      published: published !== undefined && saved.getTime() <= published,
      live: live?.id === id && saved.getTime() <= live.savedAt,
    };
  }

  return {
    labelsFor,
    protectedVersions,
    publishedThrough,
    liveSavedAt: live?.savedAt ?? liveOutsideWindow,
  };
}

export async function readPageReleases(
  client: PublishReadClient,
  scope: Scope,
  versions?: readonly string[] | null,
) {
  return await readReleases(client, scope, versions);
}

export async function readMenuReleases(
  client: PublishReadClient,
  scope: { tenantId: string; siteId: string; menuId: string },
  saves?: readonly string[],
) {
  return await readReleases(client, scope, saves);
}

const staffRows = z.array(
  z.object({
    user_id: z.guid(),
    role: z.string(),
    display_name: z.string().nullable(),
  }),
);

export async function readHistoryStaff(
  client: PublishReadClient,
  tenantId: string,
  userId?: string,
) {
  const staff = await readCompletePages((from, to) => {
    const query = client
      .rpc("tenant_member_directory", { p_tenant_id: tenantId })
      .select("user_id, display_name, role")
      .eq("role", "staff");

    if (userId) {
      query.eq("user_id", userId);
    }

    return query.order("membership_id").range(from, to);
  });

  const parsed = staffRows.safeParse(staff);

  if (!parsed.success) {
    return null;
  }

  return new Map(
    parsed.data
      .filter((row) => row.role === "staff")
      .map((row) => [row.user_id, row.display_name?.trim() || "A colleague"]),
  );
}

export async function readPruningProtection(
  client: PublishReadClient,
  scope: Scope,
  userId: string,
) {
  const releases = await readPageReleases(client, scope);

  if (!releases) {
    return null;
  }

  const staff = await readHistoryStaff(client, scope.tenantId, userId);

  return staff?.has(userId) ? releases.protectedVersions : null;
}
