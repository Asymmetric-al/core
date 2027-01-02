import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { z } from "zod";

import { readAllPages } from "../../shared/read-all-pages";

import type { PublishReadClient, WithdrawalCause } from "./reads";

export type PagePublicationState =
  | "editors_only"
  | "public"
  | "shared_by_link"
  | "older_version_public"
  | "older_version_shared_by_link"
  | "withdrawn"
  | "withdrawn_automatically";

export type PageVisibility = "shown" | "giving_off" | "not_shown" | "unchecked";

export type ReleaseStanding = {
  visibility: PageVisibility;
  hasUnavailableFund: boolean | null;
  hasEmptyGivingList: boolean | null;
  isSubjectGivingOff: boolean | null;
};

type LivePage = {
  status: "live";
  reach: "listed" | "link_only";
  path?: string | null;
  sourceVersionId: string;
  sourceUpdatedAt: string;
  visibility: PageVisibility;
};

export type PagePublicationHead =
  | LivePage
  | { status: "withdrawn"; withdrawalCause: WithdrawalCause | null };

export function pagePublicationState(
  head: PagePublicationHead | null,
  latest: { id: string; updatedAt: string },
): PagePublicationState {
  if (head?.status === "live") {
    const newerDraft =
      latest.id.toLowerCase() !== head.sourceVersionId ||
      Date.parse(latest.updatedAt) > Date.parse(head.sourceUpdatedAt);

    if (head.reach === "link_only") {
      return newerDraft ? "older_version_shared_by_link" : "shared_by_link";
    }

    return newerDraft ? "older_version_public" : "public";
  }

  if (head?.status === "withdrawn") {
    return head.withdrawalCause === "worker_restriction"
      ? "withdrawn_automatically"
      : "withdrawn";
  }

  return "editors_only";
}

const standingAnswer = z.object({
  data: z.array(
    z.object({
      release_id: z.string(),
      served: z.boolean(),
      fund_unavailable: z.boolean(),
      giving_list_empty: z.boolean(),
      subject_giving_off: z.boolean(),
    }),
  ),
  error: z.null(),
});

const UNCHECKED: ReleaseStanding = {
  visibility: "unchecked",
  hasUnavailableFund: null,
  hasEmptyGivingList: null,
  isSubjectGivingOff: null,
};

function visibilityOf(row: {
  served: boolean;
  fund_unavailable: boolean;
  giving_list_empty: boolean;
  subject_giving_off: boolean;
}): PageVisibility {
  if (!row.served) {
    return "not_shown";
  }

  return row.fund_unavailable || row.giving_list_empty || row.subject_giving_off
    ? "giving_off"
    : "shown";
}

export async function readReleaseStandings(
  client: PublishReadClient,
  input: { tenantId: string; releaseIds: readonly string[] },
): Promise<Map<string, ReleaseStanding>> {
  const ids = [...new Set(input.releaseIds.map((id) => id.toLowerCase()))];

  const standings = new Map<string, ReleaseStanding>(
    ids.map((id) => [id, UNCHECKED]),
  );

  const batchSize = budgetLimit("publish.standingRows");

  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    return standings;
  }

  await Promise.all(
    Array.from(
      { length: Math.ceil(ids.length / batchSize) },
      async (_, index) => {
        const answer = standingAnswer.safeParse(
          await client
            .rpc("web_studio_release_standing", {
              p_tenant_id: input.tenantId,
              p_release_ids: ids.slice(
                index * batchSize,
                (index + 1) * batchSize,
              ),
            })
            .setHeader("x-asym-live-fund-links", "1"),
        );

        for (const row of answer.success ? answer.data.data : []) {
          standings.set(row.release_id.toLowerCase(), {
            visibility: visibilityOf(row),
            hasUnavailableFund: row.fund_unavailable,
            hasEmptyGivingList: row.giving_list_empty,
            isSubjectGivingOff: row.subject_giving_off,
          });
        }
      },
    ),
  );

  return standings;
}

export async function readLivePageVisibility(
  client: PublishReadClient,
  input: { tenantId: string; siteId: string; locale: string },
): Promise<Map<string, PageVisibility> | null> {
  const heads = await client
    .from("site_release_heads")
    .select("doc_id, release_id", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("doc_kind", "page")
    .eq("site_id", input.siteId)
    .eq("locale", input.locale)
    .eq("status", "live");

  if (heads.error || heads.count !== heads.data.length) {
    return null;
  }

  const standings = await readReleaseStandings(client, {
    tenantId: input.tenantId,
    releaseIds: heads.data.flatMap((head) => head.release_id ?? []),
  });

  return new Map(
    heads.data.map((head) => [
      head.doc_id.toLowerCase(),
      (standings.get(head.release_id?.toLowerCase() ?? "") ?? UNCHECKED)
        .visibility,
    ]),
  );
}

const safetyWithdrawals = z.array(
  z.object({
    doc_kind: z.enum(["page", "navigation"]),
    doc_id: z.string(),
    withdrawn_at: z.string(),
    safety_hold_lifted: z.boolean(),
  }),
);

export async function readSafetyWithdrawals(
  client: PublishReadClient,
  input: { siteId: string; locale: string },
) {
  const rows = await readAllPages((from, to) =>
    client
      .rpc("site_pages_withdrawn_for_safety")
      .eq("site_id", input.siteId)
      .eq("locale", input.locale)
      .order("withdrawn_at", { ascending: false })
      .order("doc_id")
      .order("site_id")
      .range(from, to),
  ).catch(() => null);

  return safetyWithdrawals.nullable().catch(null).parse(rows);
}

export async function readWithdrawnPageIds(
  client: PublishReadClient,
  input: { tenantId: string; siteId: string; locale: string },
): Promise<string[] | null> {
  const heads = await readAllPages((from, to) =>
    client
      .from("site_release_heads")
      .select("doc_id")
      .eq("tenant_id", input.tenantId)
      .eq("doc_kind", "page")
      .eq("site_id", input.siteId)
      .eq("locale", input.locale)
      .eq("status", "withdrawn")
      .order("id")
      .range(from, to),
  ).catch(() => null);

  return heads?.map((head) => head.doc_id.toLowerCase()) ?? null;
}

export async function readPagePublicationHeads(
  client: PublishReadClient,
  input: { tenantId: string; docIds: readonly string[]; locale: string },
): Promise<
  { ok: true; value: Map<string, PagePublicationHead> } | { ok: false }
> {
  const value = new Map<string, PagePublicationHead>();
  const docIds = [...new Set(input.docIds.map((id) => id.toLowerCase()))];

  if (docIds.length === 0) {
    return { ok: true, value };
  }

  const headRes = await client
    .from("site_release_heads")
    .select("doc_id, status, path, release_id, withdrawal_cause")
    .eq("tenant_id", input.tenantId)
    .eq("doc_kind", "page")
    .eq("locale", input.locale)
    .in("doc_id", docIds);

  if (headRes.error) {
    return { ok: false };
  }

  const heads = headRes.data;

  const releaseIds = [
    ...new Set(
      heads.flatMap((head) =>
        head.status === "live" && head.release_id ? [head.release_id] : [],
      ),
    ),
  ];

  const releases = new Map<string, LivePage>();

  if (releaseIds.length > 0) {
    const [releaseRes, standings] = await Promise.all([
      client
        .from("site_releases")
        .select("id, reach, doc_version_id, doc_updated_at, published_at")
        .eq("tenant_id", input.tenantId)
        .in("id", releaseIds),
      readReleaseStandings(client, { tenantId: input.tenantId, releaseIds }),
    ]);

    if (releaseRes.error) {
      return { ok: false };
    }

    for (const release of releaseRes.data) {
      const id = release.id.toLowerCase();
      const sourceUpdatedAt = release.doc_updated_at ?? release.published_at;

      if (
        (release.reach !== "listed" && release.reach !== "link_only") ||
        !release.doc_version_id ||
        !Number.isFinite(Date.parse(sourceUpdatedAt))
      ) {
        return { ok: false };
      }

      releases.set(id, {
        status: "live",
        reach: release.reach,
        sourceVersionId: release.doc_version_id.toLowerCase(),
        sourceUpdatedAt,
        visibility: (standings.get(id) ?? UNCHECKED).visibility,
      });
    }
  }

  for (const head of heads) {
    const id = head.doc_id.toLowerCase();

    if (head.status === "live") {
      const release = head.release_id
        ? releases.get(head.release_id.toLowerCase())
        : undefined;

      if (!release) {
        return { ok: false };
      }

      value.set(id, {
        ...release,
        path: head.path ?? null,
      });
      continue;
    }

    value.set(id, {
      status: "withdrawn",
      withdrawalCause:
        head.withdrawal_cause === "manual" ||
        head.withdrawal_cause === "worker_restriction"
          ? head.withdrawal_cause
          : null,
    });
  }

  return { ok: true, value };
}
