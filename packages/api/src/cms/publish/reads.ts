type MaybeSingleResult = Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

type ListResult = Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

type QueryChain = {
  select: (columns: string) => QueryChain;
  eq: (column: string, value: string) => QueryChain;
  limit: (count: number) => ListResult;
  maybeSingle: () => MaybeSingleResult;
};

export type PublishReadClient = {
  from: (table: string) => QueryChain;
  rpc?: (
    name: string,
    params: Record<string, unknown>,
  ) => Promise<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

export type WithdrawalCause = "manual" | "worker_restriction";

export type WebStudioReleaseHeadRead = {
  head: {
    id: string;
    status: "live" | "withdrawn";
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

function parseWithdrawalCause(value: unknown): WithdrawalCause | null {
  return value === "manual" || value === "worker_restriction" ? value : null;
}

async function readSiteLiveHost(
  client: PublishReadClient,
  input: { tenantId: string; siteId: string; docKind: "page" | "navigation" },
): Promise<{ ok: true; host: string | null } | { ok: false }> {
  if (input.docKind !== "page") {
    return { ok: true, host: null };
  }

  if (typeof client.rpc !== "function") {
    return { ok: false };
  }

  const answer = await client.rpc("web_studio_site_live_host", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
  });

  if (!answer || answer.error || !Array.isArray(answer.data)) {
    return { ok: false };
  }

  const host = (answer.data[0] as { host?: unknown } | undefined)?.host;

  return {
    ok: true,
    host: typeof host === "string" && host !== "" ? host : null,
  };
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
    readSiteLiveHost(client, input),
  ]);

  if (headRes.error || defaultRes.error || !siteHost.ok) {
    return { ok: false };
  }

  const rawHead = headRes.data as {
    id?: string;
    status?: string;
    path?: string | null;
    release_id?: string | null;
    head_revision?: number;
    withdrawal_cause?: string | null;
    updated_at?: string;
  } | null;

  let releaseInfo: {
    reach: "listed" | "link_only" | null;
    sourceVersionId: string | null;
    sourceUpdatedAt: string | null;
    publishedAt: string | null;
  } = {
    reach: null,
    sourceVersionId: null,
    sourceUpdatedAt: null,
    publishedAt: null,
  };

  if (rawHead?.release_id) {
    const relRes = await client
      .from("site_releases")
      .select("id, reach, doc_version_id, doc_updated_at, published_at")
      .eq("tenant_id", input.tenantId)
      .eq("id", rawHead.release_id)
      .maybeSingle();

    if (relRes.error) {
      return { ok: false };
    }

    const rel = relRes.data as {
      reach?: string;
      doc_version_id?: string | null;
      doc_updated_at?: string | null;
      published_at?: string | null;
    } | null;

    if (rel) {
      releaseInfo = {
        reach:
          rel.reach === "listed" || rel.reach === "link_only"
            ? rel.reach
            : null,
        sourceVersionId:
          typeof rel.doc_version_id === "string"
            ? rel.doc_version_id.toLowerCase()
            : null,
        sourceUpdatedAt:
          typeof rel.doc_updated_at === "string" ? rel.doc_updated_at : null,
        publishedAt:
          typeof rel.published_at === "string" ? rel.published_at : null,
      };
    }
  }

  const rawDefault = defaultRes.data as { default_reach?: string } | null;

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
      head:
        rawHead && typeof rawHead.id === "string"
          ? {
              id: rawHead.id.toLowerCase(),
              status: rawHead.status === "live" ? "live" : "withdrawn",
              path: typeof rawHead.path === "string" ? rawHead.path : null,
              releaseId:
                typeof rawHead.release_id === "string"
                  ? rawHead.release_id.toLowerCase()
                  : null,
              headRevision: Number(rawHead.head_revision ?? 0),
              reach: releaseInfo.reach,
              sourceVersionId: releaseInfo.sourceVersionId,
              sourceUpdatedAt: releaseInfo.sourceUpdatedAt,
              withdrawalCause: parseWithdrawalCause(rawHead.withdrawal_cause),
              publishedAt: releaseInfo.publishedAt,
              updatedAt:
                typeof rawHead.updated_at === "string"
                  ? rawHead.updated_at
                  : null,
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
  if (typeof client.rpc !== "function") {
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
