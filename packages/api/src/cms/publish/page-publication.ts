import type { PublishReadClient, WithdrawalCause } from "./reads";

export type PagePublicationState =
  | "editors_only"
  | "public"
  | "shared_by_link"
  | "older_version_public"
  | "older_version_shared_by_link"
  | "withdrawn"
  | "withdrawn_automatically";

type LivePage = {
  status: "live";
  reach: "listed" | "link_only";
  sourceVersionId: string;
  publishedAt: string;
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
      Date.parse(latest.updatedAt) > Date.parse(head.publishedAt);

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
    .select("doc_id, status, release_id, withdrawal_cause")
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
    const releaseRes = await client
      .from("site_releases")
      .select("id, reach, doc_version_id, published_at")
      .eq("tenant_id", input.tenantId)
      .in("id", releaseIds);

    if (releaseRes.error) {
      return { ok: false };
    }

    for (const release of releaseRes.data) {
      if (
        (release.reach !== "listed" && release.reach !== "link_only") ||
        !release.doc_version_id ||
        !Number.isFinite(Date.parse(release.published_at))
      ) {
        return { ok: false };
      }

      releases.set(release.id.toLowerCase(), {
        status: "live",
        reach: release.reach,
        sourceVersionId: release.doc_version_id.toLowerCase(),
        publishedAt: release.published_at,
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

      value.set(id, release);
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
