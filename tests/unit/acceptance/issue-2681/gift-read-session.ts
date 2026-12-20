import { afterEach, vi } from "vitest";

import type { AuthContext } from "../../../../packages/auth/context";
import type { AssignmentRow } from "../../../../packages/auth/principal/types";

const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected gift read requests",
    );
  }
});

export async function withGiftReadSession<T>(
  auth: AuthContext,
  token: string,
  run: () => Promise<T>,
  sessionTenant = auth.tenantId,
) {
  const { assignment, userId, profileId, tenantId } = auth;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (
    !url ||
    !anon ||
    !assignment ||
    !profileId ||
    !sessionTenant ||
    !auth.isAuthenticated ||
    assignment.userId !== userId ||
    assignment.tenantId !== tenantId ||
    assignment.membershipRole !== auth.role
  ) {
    throw new Error("Missing or inconsistent gift session");
  }

  const membership: AssignmentRow = {
    id: assignment.assignmentId,
    user_id: assignment.userId,
    tenant_id: assignment.tenantId,
    role: assignment.membershipRole,
    staff_role: assignment.staffRole,
    is_tenant_admin: assignment.isTenantAdmin,
    updated_at: assignment.revision,
  };

  const send = globalThis.fetch;

  const transport: typeof fetch = async (input, init) => {
    try {
      const request = new Request(input, init);
      const { origin, pathname, searchParams } = new URL(request.url);
      const { headers, method } = request;

      if (
        origin !== new URL(url).origin ||
        headers.get("apikey") !== anon ||
        headers.get("authorization") !== `Bearer ${token}`
      ) {
        throw new Error("Unexpected gift session client");
      }

      if (!headers.has("x-asym-tenant") && !headers.has("x-asym-assignment")) {
        if (
          method === "GET" &&
          pathname === "/auth/v1/user" &&
          !searchParams.size
        ) {
          return Response.json({ id: userId, email: auth.email });
        }

        if (
          method === "GET" &&
          pathname === "/rest/v1/profiles" &&
          searchParams.size === 2 &&
          searchParams.get("select") === "id" &&
          searchParams.get("user_id") === `eq.${userId}`
        ) {
          return Response.json({ id: profileId });
        }

        if (
          method === "POST" &&
          pathname === "/rest/v1/rpc/current_user_assignments" &&
          !searchParams.size &&
          (await request.text()) === "{}"
        ) {
          return Response.json([membership]);
        }

        throw new Error("Unexpected unscoped gift request");
      }

      if (
        headers.get("x-asym-tenant") !== tenantId ||
        headers.get("x-asym-assignment") !== assignment.assignmentId ||
        !pathname.startsWith("/rest/v1/") ||
        !(
          method === "GET" ||
          method === "HEAD" ||
          (method === "POST" && pathname.startsWith("/rest/v1/rpc/"))
        )
      ) {
        throw new Error("Unexpected gift request scope");
      }

      if (sessionTenant !== tenantId) {
        headers.set("x-asym-tenant", sessionTenant);
      }

      return await send(request);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };

  vi.stubGlobal("fetch", transport);

  try {
    return await run();
  } finally {
    vi.unstubAllGlobals();
  }
}
