import type { PublishReadClient, WithdrawalCause } from "./reads";

export type PagePublicationState =
  | "editors_only"
  | "public"
  | "shared_by_link"
  | "older_version_public"
  | "withdrawn"
  | "withdrawn_automatically";

export type PagePublicationHead = {
  status: "live" | "withdrawn";
  reach: "listed" | "link_only" | null;
  sourceVersionId: string | null;
  withdrawalCause: WithdrawalCause | null;
};

export function pagePublicationState(
  head: PagePublicationHead | null,
  latestVersionId: string | null,
): PagePublicationState {
  if (head?.status === "live") {
    if (
      latestVersionId &&
      head.sourceVersionId &&
      latestVersionId.toLowerCase() !== head.sourceVersionId
    ) {
      return "older_version_public";
    }

    return head.reach === "link_only" ? "shared_by_link" : "public";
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

  const releases = new Map<
    string,
    { reach: PagePublicationHead["reach"]; sourceVersionId: string | null }
  >();

  if (releaseIds.length > 0) {
    const releaseRes = await client
      .from("site_releases")
      .select("id, reach, doc_version_id")
      .eq("tenant_id", input.tenantId)
      .in("id", releaseIds);

    if (releaseRes.error) {
      return { ok: false };
    }

    for (const release of releaseRes.data) {
      releases.set(release.id.toLowerCase(), {
        reach:
          release.reach === "listed" || release.reach === "link_only"
            ? release.reach
            : null,
        sourceVersionId:
          release.doc_version_id === null
            ? null
            : release.doc_version_id.toLowerCase(),
      });
    }
  }

  for (const head of heads) {
    const live = head.status === "live";

    const release =
      live && head.release_id
        ? releases.get(head.release_id.toLowerCase())
        : undefined;

    value.set(head.doc_id.toLowerCase(), {
      status: live ? "live" : "withdrawn",
      reach: release?.reach ?? null,
      sourceVersionId: release?.sourceVersionId ?? null,
      withdrawalCause:
        head.withdrawal_cause === "manual" ||
        head.withdrawal_cause === "worker_restriction"
          ? head.withdrawal_cause
          : null,
    });
  }

  return { ok: true, value };
}
