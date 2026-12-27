import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { readReleaseStandings } from "./page-publication";
import type { PageVisibility } from "./page-publication";

export type PublishReadClient = SupabaseClient<Database>;

export type WithdrawalCause = "manual" | "worker_restriction";

export type WebStudioReleaseHeadRead = {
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

interface ReleaseHeadMetadata {
  reach: "listed" | "link_only" | null;
  sourceVersionId: string | null;
  sourceUpdatedAt: string | null;
  publishedAt: string | null;
}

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
  },
): Promise<{ ok: true; value: WebStudioReleaseHeadRead } | { ok: false }> {
  const noLiveHost: SiteLiveHostRead = { ok: true, host: null };

  const [headRes, defaultRes, siteHost] = await Promise.all([
    client
      .from("site_release_heads")
      .select(
        "id, status, path, release_id, head_revision, withdrawal_cause, updated_at",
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
  let checks: LiveReleaseChecks = { hasUnavailableFund: false };

  let releaseInfo: ReleaseHeadMetadata = {
    reach: null,
    sourceVersionId: null,
    sourceUpdatedAt: null,
    publishedAt: null,
  };

  if (rawHead?.release_id) {
    const [relRes, liveChecks] = await Promise.all([
      client
        .from("site_releases")
        .select("id, reach, doc_version_id, doc_updated_at, published_at")
        .eq("tenant_id", input.tenantId)
        .eq("id", rawHead.release_id)
        .maybeSingle(),
      rawHead.status === "live"
        ? readLiveReleaseChecks(client, input, rawHead.release_id)
        : checks,
    ]);

    checks = liveChecks;

    if (relRes.error) {
      return { ok: false };
    }

    const rel = relRes.data;

    if (rel) {
      releaseInfo = {
        reach:
          rel.reach === "listed" || rel.reach === "link_only"
            ? rel.reach
            : null,
        sourceVersionId:
          rel.doc_version_id === null ? null : rel.doc_version_id.toLowerCase(),
        sourceUpdatedAt: rel.doc_updated_at ?? null,
        publishedAt: rel.published_at ?? null,
      };
    }
  }

  const rawDefault = defaultRes.data;

  const orgDefaultReach =
    rawDefault?.default_reach === "listed" ||
    rawDefault?.default_reach === "link_only"
      ? rawDefault.default_reach
      : null;

  return {
    ok: true,
    value: {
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
            reach: releaseInfo.reach,
            sourceVersionId: releaseInfo.sourceVersionId,
            sourceUpdatedAt: releaseInfo.sourceUpdatedAt,
            withdrawalCause: parseWithdrawalCause(rawHead.withdrawal_cause),
            publishedAt: releaseInfo.publishedAt,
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
