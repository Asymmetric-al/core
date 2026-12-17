import { vi, assert } from "vitest";
import { createAuthRequests } from "../../auth/next-auth-request";
import { LAYOUT_PREFIX, LAYOUT_SCOPE, shellFromLayout } from "./layout-shell";

export async function workspaceShell() {
  const requests = createAuthRequests();
  const unexpected: string[] = [];

  const session = Buffer.from(
    JSON.stringify({
      access_token: "workspace-fixture",
      refresh_token: "refresh-fixture",
      expires_at: 4_102_444_800,
      token_type: "bearer",
      user: { id: LAYOUT_SCOPE.userId },
    }),
  ).toString("base64url");

  const request = new Request("http://localhost:4000/tasks", {
    headers: {
      host: "localhost:4000",
      "x-forwarded-proto": "http",
      "x-asym-address-prefix": LAYOUT_PREFIX,
      "x-asym-pathname": `${LAYOUT_PREFIX}/tasks`,
      cookie: `sb-example-auth-token=base64-${session}`,
    },
  });

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);

      if (
        url.origin === "https://example.supabase.co" &&
        req.headers.get("authorization") === "Bearer workspace-fixture"
      ) {
        if (req.method === "GET" && url.pathname === "/auth/v1/user") {
          return Response.json({ id: LAYOUT_SCOPE.userId });
        }

        if (
          req.method === "GET" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${LAYOUT_SCOPE.userId}` &&
          url.searchParams.get("select") === "id"
        ) {
          return Response.json({ id: "worker-profile" });
        }

        if (
          req.method === "POST" &&
          url.pathname === "/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json([
            {
              id: LAYOUT_SCOPE.assignmentId,
              user_id: LAYOUT_SCOPE.userId,
              tenant_id: LAYOUT_SCOPE.tenantId,
              role: "missionary",
              staff_role: null,
              is_tenant_admin: false,
              updated_at: "2026-12-01T00:00:00Z",
            },
          ]);
        }
      }

      unexpected.push(`${req.method} ${url.pathname}`);
      throw new Error("Unexpected layout request");
    },
  );
  let shell: Awaited<ReturnType<typeof shellFromLayout>> | undefined;

  try {
    await requests.inRequest(request, async () => {
      shell = await shellFromLayout();

      return new Response(null);
    });
    await requests.settle();
  } finally {
    vi.unstubAllGlobals();
  }

  assert.deepEqual(unexpected, []);
  assert.isDefined(shell);

  return shell;
}
