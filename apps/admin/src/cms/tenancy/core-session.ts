import { requestScopeHeaders } from "@asym/database/request-scope-headers";
import {
  sessionCookieClient,
  sessionCookiePolicyForHeaders,
} from "@asym/database/session-cookie";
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
  if (!header) return [];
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
  if (!actor || !url || !anonKey) return null;
  const cookies = parseCookieHeader(req.headers?.get("cookie"));
  if (cookies.length === 0 || !req.headers) return null;
  const policy = sessionCookiePolicyForHeaders(
    req.headers,
    requestAddress(req),
    { url },
  );
  if (!policy) return null;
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
  if (data.session?.user?.id !== actor.userId) return null;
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
    .select("id, tenant_id, status, ministry_media_uploads()")
    .is("ministry_media_uploads", null)
    .eq("id", assetId)
    .eq("tenant_id", session.tenantId)
    .maybeSingle();
  if (error) return { kind: "unreadable" };
  if (!data) return { kind: "missing" };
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

type MissionaryLabelRow = {
  id: string;
  profile_id: string | null;
  member_profile_id: string | null;
  display_name: string | null;
};

export async function readMissionary(
  session: CoreSession,
  missionaryId: string,
): Promise<{ id: string; name: string } | null> {
  const { data, error } = await session.client.rpc("crm_missionary_labels", {
    p_tenant_id: session.tenantId,
    p_ids: [missionaryId],
  });
  if (error) throw new Error("Core could not check the missionary.");
  const row = ((data ?? []) as MissionaryLabelRow[]).find(
    (candidate) => candidate.id === missionaryId,
  );
  if (!row) return null;
  const name = row.member_profile_id ? row.display_name?.trim() : "";
  return { id: row.id, name: name || "Missionary" };
}

export async function readFund(
  session: CoreSession,
  fundId: string,
): Promise<{
  id: string;
  name: string | null;
  description: string | null;
} | null> {
  const { data, error } = await session.client
    .from("funds")
    .select("id, name, description")
    .is("system_purpose", null)
    .eq("id", fundId)
    .eq("tenant_id", session.tenantId)
    .maybeSingle();
  if (error) throw new Error("Core could not check the fund.");
  const row = data as {
    id?: unknown;
    name?: unknown;
    description?: unknown;
  } | null;
  if (!row || row.id !== fundId) return null;
  return {
    id: fundId,
    name: typeof row.name === "string" ? row.name : null,
    description: typeof row.description === "string" ? row.description : null,
  };
}
