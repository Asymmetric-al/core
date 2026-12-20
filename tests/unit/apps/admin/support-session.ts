import { NextRequest } from "next/server";
import { assert, onTestFinished, vi } from "vitest";

import { membershipsForRole } from "../../../fixtures/auth-memberships";
import { createAuthRequests } from "../../auth/next-auth-request";

export const supportTenant = "00000000-0000-4000-8000-000000000002";
const assignment = "00000000-0000-4000-8000-000000000001";
const origin = "http://127.0.0.1:54321";

const user = {
  id: "00000000-0000-4000-8000-000000000003",
  email: "user-1@example.com",
};

const sessionCookie = `base64-${Buffer.from(
  JSON.stringify({
    access_token: "support-test-access",
    refresh_token: "support-test-refresh",
    expires_at: 4_102_444_800,
    user,
  }),
).toString("base64url")}`;

export function supportSession(read: (request: Request) => Response) {
  const requests = createAuthRequests();
  const failures: unknown[] = [];
  let role: "staff" | "admin" | "super_admin" | "donor" | null = "staff";
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", origin);
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const { headers, method, url } = request;
        assert.equal(
          headers.get("authorization"),
          "Bearer support-test-access",
        );
        assert.equal(new URL(url).origin, origin);
        const [membership] = membershipsForRole(role, supportTenant);
        assert.isDefined(membership);

        if (method === "GET" && url === `${origin}/auth/v1/user`) {
          return Response.json(user);
        }

        if (
          method === "GET" &&
          url === `${origin}/rest/v1/profiles?select=id&user_id=eq.${user.id}`
        ) {
          return Response.json({ id: "profile-1" });
        }

        if (
          method === "POST" &&
          url === `${origin}/rest/v1/rpc/current_user_assignments`
        ) {
          return Response.json([
            {
              id: assignment,
              user_id: user.id,
              tenant_id: supportTenant,
              role: membership.role,
              staff_role: membership.staffRole,
              is_tenant_admin: membership.isTenantAdmin,
              updated_at: "1",
            },
          ]);
        }

        return read(request);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
  );
  onTestFinished(async () => {
    await requests.settle();
    assert.deepEqual(failures, []);
  });

  function createRequest(path: string, method = "GET") {
    const headers = new Headers({
      "x-asym-role-class": role === "donor" ? "donor" : "staff",
    });

    if (role !== null) {
      headers.set("cookie", `__Host-sb-127-auth-token=${sessionCookie}`);
    }

    return new NextRequest(`https://admin.example.test${path}`, {
      method,
      headers,
    });
  }

  return {
    request: createRequest,
    as: (next: typeof role) => {
      role = next;
    },
    inRequest: requests.inRequest,
  };
}
