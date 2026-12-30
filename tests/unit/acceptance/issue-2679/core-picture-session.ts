import { vi } from "vitest";

import { sessionCookiePolicy } from "../../../../packages/database/session-cookie";
import { createRealPgSupabaseClient } from "../issue-2680/pg-supabase-adapter";
import { removePictureEvidence } from "../issue-2680/picture-fixture";
import { createProviderSession } from "../shared/provider-session";
import { ADMIN_URL, ORIGIN } from "./cms-harness";
import type { CmsStack, Person } from "./cms-harness";

const CORE = "https://example.supabase.co";
const ANON_KEY = "example-anon-key";
const RPC = "/rest/v1/rpc/";

const PICTURE_COMMANDS = new Set([
  "current_user_assignments",
  "web_studio_active_sites",
  "read_cms_picture_uses",
  "record_cms_picture_use",
]);

function pictureTransport(login: {
  userId: string;
  sessionId: string;
  token: string;
}): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    const command = pathname.slice(RPC.length);

    if (
      origin !== CORE ||
      request.headers.get("apikey") !== ANON_KEY ||
      request.headers.get("authorization") !== `Bearer ${login.token}`
    ) {
      throw new Error("Unexpected request to Core");
    }

    if (request.method === "GET" && pathname === "/auth/v1/user") {
      return Response.json({ id: login.userId });
    }

    if (
      request.method !== "POST" ||
      !pathname.startsWith(RPC) ||
      !PICTURE_COMMANDS.has(command)
    ) {
      throw new Error("Unexpected request to Core");
    }

    const caller = createRealPgSupabaseClient(ADMIN_URL, {
      role: "authenticated",
      session: {
        userId: login.userId,
        sessionId: login.sessionId,
        tenantId: request.headers.get("x-asym-tenant") ?? "",
        assignmentId: request.headers.get("x-asym-assignment") ?? "",
      },
    });

    const { data, error } = await caller.rpc(command, await request.json());

    return error ? Response.json(error, { status: 400 }) : Response.json(data);
  };
}

function sessionCookie(userId: string, token: string) {
  const policy = sessionCookiePolicy(new URL(ORIGIN), { url: CORE, env: {} });

  if (!policy) {
    throw new Error("Core has no session cookie for this address");
  }

  const session = Buffer.from(
    JSON.stringify({
      access_token: token,
      refresh_token: "fixture-refresh",
      expires_at: 4_102_444_800,
      token_type: "bearer",
      user: { id: userId },
    }),
  ).toString("base64url");

  return `${policy.name}=base64-${session}`;
}

export async function signInWithPicture(
  s: CmsStack,
  person: Person,
  { siteId, pictureId }: { siteId: string; pictureId: string },
) {
  const { id: userId, tenantId, assignmentId, staffRole } = person;
  const email = `${userId}@example.org`;

  await s.admin.query(
    "insert into public.tenants (id, name, slug, status) values ($1, 'Pictures', $2, 'active')",
    [tenantId, `pictures-${tenantId}`],
  );
  await s.admin.query(
    "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Main website', true, 'active')",
    [siteId, tenantId],
  );
  await s.admin.query("insert into auth.users (id, email) values ($1, $2)", [
    userId,
    email,
  ]);
  await s.admin.query(
    `insert into public.profiles (id, email, full_name, role, tenant_id)
     values ($1, $2, 'Ana', 'admin', $3)
     on conflict (id) do update
       set email = excluded.email, full_name = excluded.full_name,
           role = excluded.role, tenant_id = excluded.tenant_id`,
    [userId, email, tenantId],
  );
  await s.admin.query(
    `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, revoked_at)
     values ($1, $2, $3, 'staff', $4, true, null)`,
    [assignmentId, userId, tenantId, staffRole],
  );
  await s.admin.query(
    `insert into public.media_assets
       (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type,
        content_hash, master_key, byte_size, width, height, created_by)
     values ($1::uuid, $2, 'ready', 10, 'image/webp', 'image/webp',
             repeat('a', 64), 'cms/' || $1::text, 10, 10, 10, $3)`,
    [pictureId, tenantId, userId],
  );

  const sessionId = await createProviderSession(s.admin, userId);
  const token = `session-${sessionId}`;
  const extraCookie = sessionCookie(userId, token);
  vi.stubGlobal("fetch", pictureTransport({ userId, sessionId, token }));

  return {
    extraCookie,
    confirm: () =>
      s.restAs(
        person,
        "POST",
        "/web-studio/api/web-studio/media/answers",
        {
          siteId,
          assetId: pictureId,
          revision: 0,
          action: "confirm",
          source: "own",
          safety: "no",
          lastDay: null,
        },
        { extraCookie },
      ),
    remove: async () => {
      vi.unstubAllGlobals();
      await removePictureEvidence(s.admin, [tenantId]);

      for (const table of [
        "public.media_assets",
        "authz.memberships",
        "public.sites",
        "public.profiles",
      ]) {
        await s.admin.query(`delete from ${table} where tenant_id = $1`, [
          tenantId,
        ]);
      }

      await s.admin.query("delete from auth.users where id = $1", [userId]);
      await s.admin.query("delete from public.tenants where id = $1", [
        tenantId,
      ]);
    },
  };
}
