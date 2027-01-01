import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { readLinkedPageAddress } from "@asym/lib/payments/checkout-designations";
import type { Database, Json } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { readPictureUses } from "../media/reads";
import { menuOf } from "../public/menu";
import type { PictureUse } from "../media/picture-use";
import { isAddressSource } from "./addresses";
import { readReleaseStandings } from "./page-publication";
import type { PageVisibility } from "./page-publication";

export { readMenuPreview } from "./menu-preview";

export type PublishReadClient = SupabaseClient<Database>;

export type WithdrawalCause = "manual" | "worker_restriction";

export type WebStudioReleaseHeadRead = {
  canReplace?: boolean | undefined;
  head: {
    id: string;
    status: "live" | "withdrawn";
    visibility?: PageVisibility;
    hasUnavailableFund: boolean | null;
    hasEmptyGivingList?: boolean | null;
    isSubjectGivingOff?: boolean | null;
    path: string | null;
    releaseId: string | null;
    headRevision: number;
    reach: "listed" | "link_only" | null;
    sourceVersionId: string | null;
    sourceUpdatedAt: string | null;
    withdrawalCause: WithdrawalCause | null;
    publishedAt: string | null;
    updatedAt: string | null;
  } | null;
  orgDefaultReach: "listed" | "link_only" | null;
  siteHost: string | null;
};

type LiveReleaseChecks = Pick<
  NonNullable<WebStudioReleaseHeadRead["head"]>,
  | "visibility"
  | "hasUnavailableFund"
  | "hasEmptyGivingList"
  | "isSubjectGivingOff"
>;

const fundAvailabilityAnswer = z.object({ data: z.boolean(), error: z.null() });

const liveHostRpcAnswerSchema = z.object({
  data: z.array(z.object({ host: z.string().nullable().optional() })),
  error: z.null(),
});

const givingFundAnswer = z.object({
  data: z.tuple([z.object({ fund_id: z.guid().nullable() })]),
  error: z.null(),
});

function parseWithdrawalCause(
  value: string | null | undefined,
): WithdrawalCause | null {
  return value === "manual" || value === "worker_restriction" ? value : null;
}

function hasRpcMethod(client: PublishReadClient): client is PublishReadClient {
  return typeof client.rpc === "function";
}

type SiteLiveHostRead = { ok: true; host: string | null } | { ok: false };

export async function readSiteLiveHost(
  client: PublishReadClient,
  input: { tenantId: string; siteId: string },
): Promise<SiteLiveHostRead> {
  if (!hasRpcMethod(client)) {
    return { ok: false };
  }

  const answer = await client.rpc("web_studio_site_live_host", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
  });

  const parsed = liveHostRpcAnswerSchema.safeParse(answer);

  if (!parsed.success) {
    return { ok: false };
  }

  const host = parsed.data.data[0]?.host;

  return {
    ok: true,
    host: host !== undefined && host !== null && host !== "" ? host : null,
  };
}

export async function readGivingListEmpty(
  client: PublishReadClient,
  input: { tenantId: string },
): Promise<boolean | null> {
  const answer = givingFundAnswer.safeParse(
    await client.rpc("web_studio_organization_giving_fund", {
      p_tenant_id: input.tenantId,
    }),
  );

  return answer.success ? answer.data.data[0].fund_id === null : null;
}

async function readLiveReleaseChecks(
  client: PublishReadClient,
  input: { tenantId: string; docKind: "page" | "navigation" },
  releaseId: string,
): Promise<LiveReleaseChecks> {
  if (input.docKind === "page") {
    const standings = await readReleaseStandings(client, {
      tenantId: input.tenantId,
      releaseIds: [releaseId],
    });

    return (
      standings.get(releaseId.toLowerCase()) ?? { hasUnavailableFund: null }
    );
  }

  const checked = fundAvailabilityAnswer.safeParse(
    await client.rpc("web_studio_release_fund_unavailable", {
      p_tenant_id: input.tenantId,
      p_release_id: releaseId,
    }),
  );

  return { hasUnavailableFund: checked.success ? checked.data.data : null };
}

export async function readWebStudioReleaseHead(
  client: PublishReadClient,
  input: {
    tenantId: string;
    siteId: string;
    docKind: "page" | "navigation";
    docId: string;
    locale: string;
    checkAddressSource?: boolean;
  },
): Promise<{ ok: true; value: WebStudioReleaseHeadRead } | { ok: false }> {
  const noLiveHost: SiteLiveHostRead = { ok: true, host: null };

  const [headRes, defaultRes, siteHost] = await Promise.all([
    client
      .from("site_release_heads")
      .select(
        "id, status, path, release_id, head_revision, withdrawal_cause, updated_at, release:site_releases!site_release_heads_release_fkey(id, reach, doc_version_id, doc_updated_at, published_at)",
      )
      .eq("tenant_id", input.tenantId)
      .eq("site_id", input.siteId)
      .eq("doc_kind", input.docKind)
      .eq("doc_id", input.docId)
      .eq("locale", input.locale)
      .maybeSingle(),
    client
      .from("publication_reach_defaults")
      .select("default_reach")
      .eq("tenant_id", input.tenantId)
      .maybeSingle(),
    input.docKind === "page" ? readSiteLiveHost(client, input) : noLiveHost,
  ]);

  if (headRes.error || defaultRes.error || !siteHost.ok) {
    return { ok: false };
  }

  const rawHead = headRes.data;
  const release = rawHead?.release;

  const live = rawHead?.status === "live" ? rawHead.release_id : null;

  const [checks, canReplace] = await Promise.all([
    live
      ? readLiveReleaseChecks(client, input, live)
      : { hasUnavailableFund: false },
    live &&
    input.checkAddressSource &&
    input.docKind === "page" &&
    input.locale === "en" &&
    rawHead?.path !== "/"
      ? isAddressSource(client, input, live)
      : false,
  ]);

  const rawDefault = defaultRes.data;

  const orgDefaultReach =
    rawDefault?.default_reach === "listed" ||
    rawDefault?.default_reach === "link_only"
      ? rawDefault.default_reach
      : null;

  return {
    ok: true,
    value: {
      ...(input.checkAddressSource ? { canReplace } : undefined),
      orgDefaultReach,
      siteHost: siteHost.host,
      head: rawHead
        ? {
            id: rawHead.id.toLowerCase(),
            status: rawHead.status === "live" ? "live" : "withdrawn",
            ...checks,
            path: rawHead.path ?? null,
            releaseId:
              rawHead.release_id === null
                ? null
                : rawHead.release_id.toLowerCase(),
            headRevision: rawHead.head_revision,
            reach:
              release?.reach === "listed" || release?.reach === "link_only"
                ? release.reach
                : null,
            sourceVersionId: release?.doc_version_id?.toLowerCase() ?? null,
            sourceUpdatedAt: release?.doc_updated_at ?? null,
            withdrawalCause: parseWithdrawalCause(rawHead.withdrawal_cause),
            publishedAt: release?.published_at ?? null,
            updatedAt: rawHead.updated_at ?? null,
          }
        : null,
    },
  };
}

export async function readHasLiveSiteHead(
  client: PublishReadClient,
  input: {
    tenantId: string;
    docKind: "page" | "navigation";
    docId: string;
  },
): Promise<"live" | "publishing" | "clear" | "unreadable"> {
  if (!hasRpcMethod(client)) {
    return "unreadable";
  }

  const { data, error } = await client.rpc("web_studio_publish_hold", {
    p_tenant_id: input.tenantId,
    p_doc_kind: input.docKind,
    p_doc_id: input.docId.toLowerCase(),
  });

  if (error) {
    return "unreadable";
  }

  if (data === "live" || data === "publishing" || data === "clear") {
    return data;
  }

  return "unreadable";
}

export async function readSitePublishResult(
  client: PublishReadClient,
  input: {
    tenantId: string;
    siteId: string;
    requestKey: string;
    fingerprint?: string | undefined;
    withdrawal?: boolean;
  },
) {
  return await client.rpc("read_site_publish_result", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
    p_request_key: input.requestKey,
    p_request_fingerprint: input.fingerprint ?? null,
    p_withdrawal: input.withdrawal ?? false,
  });
}

const pageLinks = z.object({
  unchangedParent: z.boolean(),
  links: z.record(z.string(), z.string()),
  redirects: z.record(z.string(), z.enum(["repair", "replacement"])).optional(),
  returning: z.record(z.string(), z.enum(["page", "repair"])).optional(),
});

export async function readSitePageLinks(
  client: PublishReadClient,
  input: {
    tenantId: string;
    siteId: string;
    paths: string[];
    pageId?: string;
    parentId?: string;
  },
) {
  const batchSize = budgetLimit("publish.linkPaths");

  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error("Could not check the page addresses. Try again.");
  }

  const paths = [...new Set(input.paths)];
  const links: Record<string, string> = {};
  const redirects = new Map<string, "repair" | "replacement">();
  const returning = new Map<string, "page" | "repair">();
  let unchangedParent = true;

  for (let start = 0; start < Math.max(1, paths.length); start += batchSize) {
    const { data, error } = await client.rpc("web_studio_page_links", {
      p_tenant_id: input.tenantId,
      p_site_id: input.siteId,
      p_paths: paths.slice(start, start + batchSize),
      p_page_doc_id: input.pageId,
      p_parent_page_id: input.parentId,
    });

    const parsed = pageLinks.safeParse(data);

    if (error || !parsed.success) {
      throw new Error("Could not check the page addresses. Try again.");
    }

    unchangedParent &&= parsed.data.unchangedParent;
    Object.assign(links, parsed.data.links);

    for (const [path, kind] of Object.entries(parsed.data.redirects ?? {})) {
      redirects.set(path, kind);
    }

    for (const [path, kind] of Object.entries(parsed.data.returning ?? {})) {
      returning.set(path, kind);
    }
  }

  return { links, redirects, returning, unchangedParent };
}

const branchPages = z.object({
  count: z.number().int(),
  matches: z.number().int(),
  blockerCount: z.number().int(),
  tooLarge: z.boolean(),
  rows: z.array(
    z.object({
      pageId: z.guid(),
      title: z.string(),
      oldPath: z.string(),
      newPath: z.string(),
      blocker: z.string().nullable(),
      pictureBlocked: z.boolean().optional(),
    }),
  ),
});

const branchReview = branchPages.extend({
  withPreparation: branchPages.optional(),
  prepared: z.int().nonnegative().optional(),
  changed: z.boolean().optional(),
  search: z.string().optional(),
  offset: z.int().nonnegative().optional(),
  rootBlocker: z.string().nullable(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});

const branchProgress = z.object({ prepared: z.int().nonnegative() });

export async function prepareSitePageBranch(
  client: PublishReadClient,
  input: {
    tenantId: string;
    siteId: string;
    docId: string;
    path: string;
    digest: string;
    prepared: number;
    search: string;
    offset: number;
  },
) {
  const { data, error } = await client.rpc("prepare_site_page_branch", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
    p_page_doc_id: input.docId,
    p_path: input.path,
    p_digest: input.digest,
    p_prepared: input.prepared,
    p_search: input.search,
    p_offset: input.offset,
  });

  return error ? { error } : { progress: branchProgress.parse(data) };
}

export async function readSitePageBranch(
  client: PublishReadClient,
  input: {
    tenantId: string;
    siteId: string;
    docId: string;
    path: string;
    prepares: boolean;
    resume: boolean;
    search: string;
    offset: number;
  },
) {
  const { data, error } = await client.rpc("review_site_page_branch", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
    p_page_doc_id: input.docId,
    p_path: input.path,
    p_search: input.resume ? null : input.search,
    p_offset: input.offset,
  });

  if (error) {
    return { error };
  }

  const { withPreparation, ...parsed } = branchReview.parse(data);

  const review = {
    ...parsed,
    ...(input.prepares ? withPreparation : undefined),
  };

  const pictures = new Map<string, string>();

  const rows = review.rows.map(({ pictureBlocked, ...page }) => {
    if (pictureBlocked) {
      pictures.set(page.pageId, page.oldPath);
    }

    return page;
  });

  return { review: { ...review, rows }, pictures };
}

export async function readBlockedPagePictures(
  client: PublishReadClient,
  tenantId: string,
  siteId: string,
  pages: ReadonlyMap<string, string>,
) {
  const problems = new Map<string, PictureUse>();
  const docIds = [...pages.keys()];

  if (!docIds.length) {
    return problems;
  }

  const heads = await client
    .from("site_release_heads")
    .select("doc_id, release_id, path")
    .eq("tenant_id", tenantId)
    .eq("site_id", siteId)
    .eq("doc_kind", "page")
    .eq("locale", "en")
    .eq("status", "live")
    .in("doc_id", docIds);

  if (heads.error) {
    return problems;
  }

  const releases = new Map<string, string>();

  for (const head of heads.data) {
    if (head.release_id && pages.get(head.doc_id) === head.path) {
      releases.set(head.release_id, head.doc_id);
    }
  }

  const standings = await readReleaseStandings(client, {
    tenantId,
    releaseIds: [...releases.keys()],
  });

  for (const releaseId of releases.keys()) {
    const visibility = standings.get(releaseId)?.visibility;

    if (visibility !== "shown" && visibility !== "giving_off") {
      releases.delete(releaseId);
    }
  }

  if (!releases.size) {
    return problems;
  }

  const uses = await client
    .from("media_uses")
    .select("release_id, asset_id")
    .eq("tenant_id", tenantId)
    .in("release_id", [...releases.keys()])
    .order("asset_id");

  if (uses.error) {
    return problems;
  }

  const answers = await readPictureUses(client, tenantId, siteId, [
    ...new Set(uses.data.map((use) => use.asset_id)),
  ]);

  const blocked = new Map(
    answers
      .filter(
        (answer) => answer.siteId === siteId && answer.state !== "allowed",
      )
      .map((answer) => [answer.assetId, answer]),
  );

  for (const use of uses.data) {
    const pageId = use.release_id && releases.get(use.release_id);
    const answer = blocked.get(use.asset_id);

    if (pageId && answer && !problems.has(pageId)) {
      problems.set(pageId, answer);
    }
  }

  return problems;
}

const draftLinksAnswer = z.object({
  data: z.array(z.string()),
  error: z.null(),
});

export async function readLinksToPage(
  client: PublishReadClient,
  input: { tenantId: string; siteId: string; pageId: string; hrefs: string[] },
): Promise<ReadonlySet<string> | null> {
  if (input.hrefs.length > budgetLimit("menu.typedLinks")) {
    return null;
  }

  const answer = draftLinksAnswer.safeParse(
    await client.rpc("web_studio_links_to_page", {
      p_tenant_id: input.tenantId,
      p_site_id: input.siteId,
      p_page_doc_id: input.pageId,
      p_hrefs: input.hrefs,
    }),
  );

  const requested = new Set(input.hrefs);

  return answer.success && answer.data.data.every((href) => requested.has(href))
    ? new Set(answer.data.data)
    : null;
}

export type MenuPlace = { group: string | null; label: string; home?: boolean };

type MenuPage = { tenantId: string; siteId: string; pageId: string };

export async function readMenuPageHead(
  client: PublishReadClient,
  input: MenuPage,
) {
  const { data, error } = await client
    .from("site_release_heads")
    .select("status, path, withdrawal_cause")
    .eq("tenant_id", input.tenantId)
    .eq("site_id", input.siteId)
    .eq("doc_kind", "page")
    .eq("doc_id", input.pageId)
    .eq("locale", "en")
    .maybeSingle();

  return error ? undefined : data;
}

export function opensMenuHome(
  href: string | null | undefined,
  hosts: ReadonlySet<string>,
) {
  return readLinkedPageAddress(href, hosts) === "/";
}

const shownLink = z.object({
  href: z.string(),
  prominent: z.boolean().default(false),
  placement: z.boolean().catch(false),
});

type ShownLink = z.output<typeof shownLink> & { place: MenuPlace };

type LiveMenu = { menuId: string; links: ShownLink[] };

type ReadHosts = (hrefs: string[]) => Promise<ReadonlySet<string>>;

const footerBody = z.object({ footer: z.json() });

function shownLinks(body: Json, purpose: "primary" | "footer") {
  const links: ShownLink[] = [];

  menuOf(body, "", purpose, (source, place) => {
    links.push({ ...shownLink.parse(source), place });
  });

  return links;
}

async function addHomeLinks(
  client: PublishReadClient,
  input: MenuPage,
  menus: LiveMenu[],
  readHosts?: ReadHosts,
) {
  const host = await readSiteLiveHost(client, input);

  if (!host.ok) {
    return null;
  }

  if (!host.host) {
    return menus;
  }

  const [heads, site] = await Promise.all([
    client
      .from("site_release_heads")
      .select("doc_id, menu_purpose")
      .eq("tenant_id", input.tenantId)
      .eq("site_id", input.siteId)
      .eq("doc_kind", "navigation")
      .eq("locale", "en")
      .eq("status", "live"),
    client
      .rpc("read_public_site", { p_host: host.host })
      .setHeader("x-asym-live-fund-links", "1"),
  ]);

  const row = site.data?.[0];

  if (heads.error || site.error || (row && row.site_id !== input.siteId)) {
    return null;
  }

  if (!row) {
    return menus;
  }

  const footer = footerBody.safeParse(row.navigation).data?.footer;

  const candidates = heads.data.map(({ doc_id, menu_purpose }) => {
    const purpose = menu_purpose === "footer" ? "footer" : "primary";
    const body = purpose === "footer" ? (footer ?? null) : row.navigation;

    return { menuId: doc_id, links: shownLinks(body, purpose) };
  });

  const hosts = readHosts
    ? await readHosts(
        candidates.flatMap(({ links }) => links.map(({ href }) => href)),
      )
    : new Set([host.host]);

  for (const { menuId, links } of candidates) {
    const existing = menus.find((menu) => menu.menuId === menuId);
    const menu: LiveMenu = existing ?? { menuId, links: [] };

    for (const link of links) {
      const known = menu.links.some(
        ({ href, prominent, place }) =>
          href === link.href &&
          prominent === link.prominent &&
          place.label === link.place.label &&
          place.group === link.place.group,
      );

      if (!known && opensMenuHome(link.href, hosts)) {
        menu.links.push({ ...link, place: { ...link.place, home: true } });
      }
    }

    if (!existing && menu.links.length) {
      menus.push(menu);
    }
  }

  return menus;
}

const liveMenuAnswer = z.array(
  z.object({
    menuId: z.guid(),
    purpose: z.enum(["primary", "footer"]),
    body: z.json(),
  }),
);

export async function readLiveMenuPlacements(
  client: PublishReadClient,
  input: MenuPage & { home?: boolean },
  readHosts?: ReadHosts,
): Promise<{ menuId: string; places: MenuPlace[] }[] | null> {
  const { data, error } = await client
    .rpc("web_studio_menu_placements_v2", {
      p_tenant_id: input.tenantId,
      p_site_id: input.siteId,
      p_page_doc_id: input.pageId,
    })
    .setHeader("x-asym-live-fund-links", "1");

  const answer = liveMenuAnswer.safeParse(data);

  if (error || !answer.success) {
    return null;
  }

  const matches = answer.data.map(({ menuId, purpose, body }) => ({
    menuId,
    links: shownLinks(body, purpose).filter((link) => link.placement),
  }));

  const menus = input.home
    ? await addHomeLinks(client, input, matches, readHosts)
    : matches;

  return (
    menus?.map(({ menuId, links }) => ({
      menuId,
      places: links.map(({ place }) => place),
    })) ?? null
  );
}

export {
  readOldAddresses,
  repairAddress,
  searchAddressTargets,
  withdrawToPage,
} from "./addresses";
