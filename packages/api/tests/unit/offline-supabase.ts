import { expect, onTestFinished, vi } from "vitest";

export const tenantId = "5e694d2e-e4b0-4438-9fa9-5f6e2564561e";
export const userId = "11111111-1111-1111-1111-111111111111";
export const assignmentId = "00000000-0000-4000-8000-000000000152";

const currentUserRead = new Request("http://127.0.0.1:54321/auth/v1/user", {
  method: "GET",
});

export function isCurrentUserRead(request: Request) {
  return (
    request.method === currentUserRead.method &&
    request.url === currentUserRead.url
  );
}

export function callerHeaders(
  role: "staff" | "missionary" | "donor" = "staff",
) {
  return { authorization: "Bearer offline-user", "x-asym-role-class": role };
}

type Respond = (url: URL, request: Request) => Promise<Response> | Response;

export function offlineFetch(respond: Respond) {
  const failures: unknown[] = [];
  const requests: Request[] = [];

  const transport: typeof fetch = async (input, init) => {
    try {
      const request = new Request(input, init);
      requests.push(request);
      const url = new URL(request.url);
      expect(url.origin).toBe("http://127.0.0.1:54321");

      return await respond(url, request);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal("fetch", transport);
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    expect(failures).toEqual([]);
  });

  return requests;
}

export function offlineCaller(
  respond: Respond,
  {
    role = "staff",
    admin = false,
    authenticated = true,
  }: {
    role?: "staff" | "missionary" | "donor";
    admin?: boolean;
    authenticated?: boolean;
  } = {},
) {
  return offlineFetch((url, request) => {
    const { headers } = request;
    expect(headers.get("authorization")).toBe("Bearer offline-user");
    expect(headers.get("apikey")).toBe("test-anon-key");

    if (isCurrentUserRead(request)) {
      return authenticated
        ? Response.json({ id: userId })
        : Response.json({ message: "Signed out" }, { status: 401 });
    }

    switch (url.pathname) {
      case "/rest/v1/profiles": {
        expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);

        return Response.json({ id: "00000000-0000-4000-8000-000000000011" });
      }

      case "/rest/v1/rpc/current_user_assignments": {
        return Response.json([
          {
            id: assignmentId,
            user_id: userId,
            tenant_id: tenantId,
            role,
            staff_role: role === "staff" ? "finance" : null,
            is_tenant_admin: admin,
            updated_at: "2026-11-01T00:00:00Z",
          },
        ]);
      }

      default: {
        if (
          url.pathname === "/rest/v1/rpc/check_staff_session" &&
          !headers.has("x-asym-tenant")
        ) {
          return Response.json({
            state: "active",
            user_id: userId,
            session_id: "00000000-0000-4000-8000-000000000153",
          });
        }

        expect(headers.get("x-asym-tenant")).toBe(tenantId);
        expect(headers.get("x-asym-assignment")).toBe(assignmentId);

        return respond(url, request);
      }
    }
  });
}
