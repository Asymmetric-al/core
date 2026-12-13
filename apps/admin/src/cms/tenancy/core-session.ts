import { readHasLiveSiteHead } from "@asym/api/cms/publish/reads";
import type { PublishReadClient } from "@asym/api/cms/publish/reads";
import { requestScopeHeaders } from "@asym/database/request-scope-headers";
import {
  sessionCookieClient,
  sessionCookiePolicyForHeaders,
} from "@asym/database/session-cookie";
import {
  CORE_SHARED_HOSTS,
  normalizeCoreHost,
} from "@asym/lib/payments/checkout-designations";
import { createServerClient } from "@supabase/ssr";

import { readEditingActor } from "../access/tenant-context";

import type { PayloadRequest } from "payload";

type CoreSessionClient = Pick<
  ReturnType<typeof createServerClient>,
  "auth" | "from" | "rpc"
>;

export type CoreSession = {
  client: CoreSessionClient;
  tenantId: string;
};

type Dependencies = {
  createClient?: typeof createServerClient;
};

function parseCookieHeader(header: string | null | undefined) {
  if (!header) {
    return [];
  }

  return header
    .split(";")
    .map((cookie) => cookie.trim())
    .filter(Boolean)
    .map((cookie) => {
      const [name, ...value] = cookie.split("=");

      return { name: name ?? "", value: value.join("=") };
    })
    .filter((cookie) => cookie.name.length > 0);
}

function requestAddress(req: PayloadRequest): URL | null {
  try {
    return req.url ? new URL(req.url) : null;
  } catch {
    return null;
  }
}

export async function openCoreSession(
  req: PayloadRequest,
  dependencies: Dependencies = {},
): Promise<CoreSession | null> {
  const actor = readEditingActor(req);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!actor || !url || !anonKey) {
    return null;
  }

  const cookies = parseCookieHeader(req.headers?.get("cookie"));

  if (cookies.length === 0 || !req.headers) {
    return null;
  }

  const policy = sessionCookiePolicyForHeaders(
    req.headers,
    requestAddress(req),
    { url },
  );

  if (!policy) {
    return null;
  }

  const client = (dependencies.createClient ?? createServerClient)(
    url,
    anonKey,
    {
      ...sessionCookieClient(policy, { getAll: () => cookies }).options,
      global: {
        headers: requestScopeHeaders({
          tenantId: actor.tenantId,
          assignmentId: actor.assignmentId,
        }),
      },
    },
  );

  const { data } = await client.auth.getSession();

  if (data.session?.user?.id !== actor.userId) {
    return null;
  }

  return { client, tenantId: actor.tenantId };
}

export type MediaCustody = {
  id: string;
  tenant_id: string;
  status: string;
};

export type MediaCustodyRead =
  | { kind: "found"; asset: MediaCustody }
  | { kind: "missing" }
  | { kind: "unreadable" };

export async function readMediaCustody(
  session: CoreSession,
  assetId: string,
): Promise<MediaCustodyRead> {
  const { data, error } = await session.client
    .from("media_assets")
    .select(
      "id, tenant_id, status, ministry_media_uploads(), donor_avatar_uploads()",
    )
    .is("ministry_media_uploads", null)
    .is("donor_avatar_uploads", null)
    .is("care_purpose", null)
    .eq("id", assetId)
    .eq("tenant_id", session.tenantId)
    .maybeSingle();

  if (error) {
    return { kind: "unreadable" };
  }

  if (!data) {
    return { kind: "missing" };
  }

  const row = data as Partial<MediaCustody>;

  if (
    typeof row.id !== "string" ||
    typeof row.tenant_id !== "string" ||
    typeof row.status !== "string" ||
    row.tenant_id.toLowerCase() !== session.tenantId.toLowerCase()
  ) {
    return { kind: "unreadable" };
  }

  return {
    kind: "found",
    asset: {
      id: row.id.toLowerCase(),
      tenant_id: row.tenant_id.toLowerCase(),
      status: row.status,
    },
  };
}

type MissionarySubjectRow = {
  id: string;
  public_name: string | null;
  security_level: string | null;
  security_level_source: string | null;
};

export async function readMissionary(
  session: CoreSession,
  missionaryId: string,
): Promise<{
  id: string;
  name: string;
  securityLevel: string | null;
  securityLevelSource: string | null;
} | null> {
  const target = missionaryId.toLowerCase();

  const { data, error } = await session.client.rpc(
    "web_studio_missionary_subject",
    {
      p_tenant_id: session.tenantId,
      p_missionary_id: target,
    },
  );

  if (error) {
    throw new Error("Core could not check the missionary.");
  }

  const row = ((data ?? []) as MissionarySubjectRow[]).find(
    (candidate) => candidate.id.toLowerCase() === target,
  );

  if (!row) {
    return null;
  }

  const name = row.public_name?.trim() ?? "";

  return {
    id: row.id.toLowerCase(),
    name: name || "Missionary",
    securityLevel: row.security_level ?? null,
    securityLevelSource: row.security_level_source ?? null,
  };
}

type FundSubjectRow = {
  id: string;
  public_name: string | null;
  public_description: string | null;
  is_active: boolean | null;
  missionary_id: string | null;
  worker_security_level: string | null;
  worker_security_level_source: string | null;
};

export async function readFund(
  session: CoreSession,
  fundId: string,
): Promise<{
  id: string;
  name: string | null;
  description: string | null;
  isActive: boolean;
  missionaryId: string | null;
} | null> {
  const target = fundId.toLowerCase();

  const { data, error } = await session.client.rpc("web_studio_fund_subject", {
    p_tenant_id: session.tenantId,
    p_fund_id: target,
  });

  if (error) {
    throw new Error("Core could not check the fund.");
  }

  const row = ((data ?? []) as FundSubjectRow[]).find(
    (candidate) => candidate.id.toLowerCase() === target,
  );

  if (!row) {
    return null;
  }

  return {
    id: row.id.toLowerCase(),
    name: typeof row.public_name === "string" ? row.public_name : null,
    description:
      typeof row.public_description === "string"
        ? row.public_description
        : null,
    isActive: row.is_active === true,
    missionaryId:
      typeof row.missionary_id === "string"
        ? row.missionary_id.toLowerCase()
        : null,
  };
}

export async function readPublishHosts(
  session: CoreSession,
): Promise<ReadonlySet<string>> {
  const hosts = new Set<string>(CORE_SHARED_HOSTS);

  const { data, error } = await session.client.rpc("web_studio_publish_hosts", {
    p_tenant_id: session.tenantId,
  });

  if (error) {
    throw new Error("Core could not read verified organization hosts.");
  }

  if (Array.isArray(data)) {
    for (const row of data as { host?: unknown }[]) {
      const normalized =
        typeof row?.host === "string" ? normalizeCoreHost(row.host) : null;

      if (normalized) {
        hosts.add(normalized);
      }
    }
  }

  return hosts;
}

export async function readLiveSitePages(
  session: CoreSession,
  siteId: string,
  locale: string,
): Promise<Map<string, string>> {
  const { data, error } = await session.client.rpc(
    "web_studio_live_site_pages",
    {
      p_tenant_id: session.tenantId,
      p_site_id: siteId,
      p_locale: locale,
    },
  );

  if (error) {
    throw new Error("Core could not read live site pages.");
  }

  const paths = new Map<string, string>();

  if (Array.isArray(data)) {
    for (const row of data as { doc_id?: unknown; path?: unknown }[]) {
      if (
        typeof row?.doc_id === "string" &&
        row.doc_id.length > 0 &&
        typeof row?.path === "string" &&
        row.path.length > 0
      ) {
        paths.set(row.doc_id.toLowerCase(), row.path);
      }
    }
  }

  return paths;
}

export async function hasLiveSiteHead(
  session: CoreSession,
  docKind: "page" | "navigation",
  docId: string,
): Promise<"live" | "publishing" | "clear" | "unreadable"> {
  return await readHasLiveSiteHead(
    session.client as unknown as PublishReadClient,
    {
      tenantId: session.tenantId,
      docKind,
      docId,
    },
  );
}
