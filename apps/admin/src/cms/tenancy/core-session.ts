import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { readHasLiveSiteHead } from "@asym/api/cms/publish/reads";
import {
  providerDidNotAnswer,
  rejectedUserRead,
} from "@asym/auth/provider-answer";
import { admitPublicRequest } from "@asym/auth/release-admission";
import { requestScopeHeaders } from "@asym/database/request-scope-headers";
import {
  sessionCookieClient,
  sessionCookiePolicyForHeaders,
} from "@asym/database/session-cookie";
import {
  CORE_SHARED_HOSTS,
  inspectCoreAddressCandidate,
  normalizeCoreHost,
} from "@asym/lib/payments/checkout-designations";
import { createServerClient } from "@supabase/ssr";
import { APIError } from "payload";
import { z } from "zod";

import { isString } from "../../../lib/value-guards";
import { readEditingActor } from "../access/tenant-context";
import { markWebStudioUnavailable } from "../auth/web-studio-refusal";

import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type { Database } from "@asym/database/types";
import type { PayloadRequest } from "payload";

type CoreSessionClient = ServerSupabaseClient;

export type CoreSession = {
  client: CoreSessionClient;
  tenantId: string;
};

type CoreSessionClientOptions = ReturnType<
  typeof sessionCookieClient
>["options"] & {
  global?: {
    headers?: Record<string, string>;
  };
};

function createDefaultCoreSessionClient(
  url: string,
  anonKey: string,
  options: CoreSessionClientOptions,
): CoreSessionClient {
  return createServerClient<Database>(url, anonKey, options);
}

type Dependencies = {
  createClient?: typeof createDefaultCoreSessionClient;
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

  if (cookies.length === 0) {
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

  const createClient =
    dependencies.createClient ?? createDefaultCoreSessionClient;

  const client = createClient(url, anonKey, {
    ...sessionCookieClient(policy, { getAll: () => cookies }).options,
    global: {
      headers: requestScopeHeaders({
        tenantId: actor.tenantId,
        assignmentId: actor.assignmentId,
      }),
    },
  });

  const { data, error } = await client.auth
    .getSession()
    .catch(rejectedUserRead);

  if (!("session" in data) || data.session?.user?.id !== actor.userId) {
    if (providerDidNotAnswer(error)) {
      markWebStudioUnavailable(req);
    }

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

  if (
    !isString(data.id) ||
    !isString(data.tenant_id) ||
    !isString(data.status) ||
    data.tenant_id.toLowerCase() !== session.tenantId.toLowerCase()
  ) {
    return { kind: "unreadable" };
  }

  return {
    kind: "found",
    asset: {
      id: data.id.toLowerCase(),
      tenant_id: data.tenant_id.toLowerCase(),
      status: data.status,
    },
  };
}

export const TEMPLATE_UNAVAILABLE =
  "This template is unavailable right now. Choose another template or try again later.";

const missionaryRows = z
  .array(
    z.object({
      id: z.guid(),
      public_name: z.string().nullable(),
      security_level: z.string().nullable(),
      security_level_source: z.string().nullable(),
    }),
  )
  .max(1);

const fundRows = z
  .array(
    z.object({
      id: z.guid(),
      public_name: z.string().nullable(),
      public_description: z.string().nullable(),
      is_active: z.boolean(),
      missionary_id: z.guid().nullable(),
      worker_security_level: z.string().nullable(),
      worker_security_level_source: z.string().nullable(),
    }),
  )
  .max(1);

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

  const parsed = missionaryRows.safeParse(data);

  if (!parsed.success) {
    throw new APIError(TEMPLATE_UNAVAILABLE, 409);
  }

  const row = parsed.data.find(
    (candidate) => candidate.id.toLowerCase() === target,
  );

  if (!row) {
    return null;
  }

  const name = row.public_name?.trim() ?? "";

  return {
    id: row.id.toLowerCase(),
    name: name || "Missionary",
    securityLevel: row.security_level,
    securityLevelSource: row.security_level_source,
  };
}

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

  const parsed = fundRows.safeParse(data);

  if (!parsed.success) {
    throw new APIError(TEMPLATE_UNAVAILABLE, 409);
  }

  const row = parsed.data.find(
    (candidate) => candidate.id.toLowerCase() === target,
  );

  if (!row) {
    return null;
  }

  return {
    id: row.id.toLowerCase(),
    name: row.public_name,
    description: row.public_description,
    isActive: row.is_active,
    missionaryId: row.missionary_id?.toLowerCase() ?? null,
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
    for (const row of data) {
      const normalized = isString(row?.host)
        ? normalizeCoreHost(row.host)
        : null;

      if (normalized) {
        hosts.add(normalized);
      }
    }
  }

  return hosts;
}

export async function readLinkedSiteHosts(
  session: CoreSession,
  siteId: string,
  links: readonly string[],
  publishHosts: ReadonlySet<string>,
): Promise<{
  siteHosts: ReadonlySet<string>;
  uncheckedHosts: ReadonlySet<string>;
}> {
  const linked = new Set(
    links.flatMap((href) => {
      const { host } = inspectCoreAddressCandidate(href);

      return host !== null &&
        publishHosts.has(host) &&
        !CORE_SHARED_HOSTS.includes(host)
        ? [host]
        : [];
    }),
  );

  const answers = await Promise.all(
    Array.from(linked, async (host) => ({
      host,
      admission: await admitPublicRequest(host, null, session.client),
    })),
  );

  return {
    siteHosts: new Set(
      answers.flatMap(({ host, admission }) =>
        admission.kind === "admitted" && admission.siteId === siteId
          ? [host]
          : [],
      ),
    ),
    uncheckedHosts: new Set(
      answers.flatMap(({ host, admission }) =>
        admission.kind === "unavailable" ? [host] : [],
      ),
    ),
  };
}

export async function readLiveSitePages(
  session: CoreSession,
  siteId: string,
  locale: string,
): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  const pageSize = budgetLimit("publish.livePageRows");

  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new Error("Core could not read live site pages.");
  }

  for (let offset = 0; ; offset += pageSize) {
    const query = session.client.rpc("web_studio_live_site_pages", {
      p_tenant_id: session.tenantId,
      p_site_id: siteId,
      p_locale: locale,
    });

    const paged = "order" in query;

    const { data, error } = await (paged
      ? query.order("doc_id").range(offset, offset + pageSize - 1)
      : query);

    if (error) {
      throw new Error("Core could not read live site pages.");
    }

    if (!Array.isArray(data)) {
      break;
    }

    for (const row of data) {
      if (
        isString(row?.doc_id) &&
        row.doc_id.length > 0 &&
        isString(row?.path) &&
        row.path.length > 0
      ) {
        paths.set(row.doc_id.toLowerCase(), row.path);
      }
    }

    if (data.length !== pageSize || !paged) {
      break;
    }
  }

  return paths;
}

export async function hasLiveSiteHead(
  session: CoreSession,
  docKind: "page" | "navigation",
  docId: string,
): Promise<"live" | "publishing" | "clear" | "unreadable"> {
  return await readHasLiveSiteHead(session.client, {
    tenantId: session.tenantId,
    docKind,
    docId,
  });
}

export async function readMediaEditorStatus(
  req: PayloadRequest,
  assetId: string,
): Promise<"contained" | "deleted" | null> {
  try {
    const session = await openCoreSession(req);

    if (!session) {
      return null;
    }

    const custody = await readMediaCustody(session, assetId);

    if (
      custody.kind !== "found" ||
      custody.asset.id !== assetId.toLowerCase()
    ) {
      return null;
    }

    const { status } = custody.asset;

    return status === "contained" || status === "deleted" ? status : null;
  } catch {
    return null;
  }
}
