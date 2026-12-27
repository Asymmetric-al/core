import "next/dist/server/node-environment-baseline";
import { readdirSync } from "node:fs";
import { expectUnusedAdminClient } from "../fixtures/expect-unused-admin-client";
import { NextRequest } from "next/server";
import { sessionCookiePolicyForRequest } from "@asym/database/session-cookie";
import { createAuditLogger } from "@asym/lib/audit/logger";
import {
  sessionCookie,
  withRequestStore,
} from "../../packages/api/tests/unit/next-request-store";
import { runWithOperationResources } from "../../packages/api/src/shared/with-operation";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  DELETE as unlikePost,
  POST as likePost,
} from "../../packages/api/src/posts/like";
import {
  DELETE as unprayForPost,
  POST as prayForPost,
} from "../../packages/api/src/posts/prayer";

/**
 * Rewritten by the WP2a sweep (AL-2675; plan 7.1, NR-68): the routes took
 * their tenant from the caller's `profiles.tenant_id`; they now take the
 * tenant of the request's resolved assignment and read no profile. The old
 * "missing profile" denial is now "no resolved assignment" (401 before any
 * lookup); the others keep their meaning.
 */
const revalidateTagMock = vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");

  return vi.fn();
});

afterAll(expectUnusedAdminClient);

const getAdminClientMock = vi.fn((): never => {
  throw new Error("Unexpected admin client");
});

const failures: unknown[] = [];

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record exact post tag and profile invalidations, including zero calls on denial and no-op writes, without a live Next incremental cache.
vi.mock("next/cache", () => ({
  revalidateTag: revalidateTagMock,
}));

const POST_ID = "00000000-0000-4000-8000-000000000001";
const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DONOR_ASSIGNMENT_ID = "00000000-0000-4000-8000-0000000000d1";
const USER_ID = "11111111-1111-4111-8111-111111111112";
const reactionUrl = `https://example.test/api/posts/${POST_ID}/reaction`;

type MutationHandler = (
  request: NextRequest,
  context: { params: Promise<{ postId: string }> },
) => Promise<Response>;

interface RequestClientOptions {
  /** The resolved request: a donor assignment in TENANT_ID, or none. */
  session?: "donor" | "signed-out" | "no-assignment";
  rpcResult?: { data: unknown; error: unknown };
}

function mockRequestClient({
  session = "donor",
  rpcResult = { data: { applied: true }, error: null },
}: RequestClientOptions = {}) {
  const readUser = vi.fn();
  const requestRpc = vi.fn();
  const from = vi.fn();
  const scopes: { tenantId: string | null; assignmentId: string | null }[] = [];

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        assert.strictEqual(url.origin, "https://proj.supabase.co");
        assert.strictEqual(
          request.headers.get("authorization"),
          "Bearer offline-user",
        );
        assert.strictEqual(request.headers.get("apikey"), "anon-key");

        if (
          request.method === "GET" &&
          url.pathname === "/auth/v1/user" &&
          !url.search
        ) {
          readUser();

          return session === "signed-out"
            ? Response.json({ message: "Signed out" }, { status: 401 })
            : Response.json({ id: USER_ID });
        }

        assert.notStrictEqual(session, "signed-out");

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("select") === "id" &&
          url.searchParams.get("user_id") === `eq.${USER_ID}` &&
          url.searchParams.size === 2
        ) {
          return Response.json({ id: "profile-one" });
        }

        if (!url.pathname.startsWith("/rest/v1/rpc/")) {
          from(url.pathname);
          throw new Error("Unexpected reaction table request");
        }

        assert.strictEqual(request.method, "POST");
        assert.strictEqual(url.search, "");
        const body: unknown = await request.json();

        if (url.pathname === "/rest/v1/rpc/current_user_assignments") {
          assert.deepStrictEqual(body, {});

          return Response.json(
            session === "no-assignment"
              ? []
              : [
                  {
                    id: DONOR_ASSIGNMENT_ID,
                    user_id: USER_ID,
                    tenant_id: TENANT_ID,
                    role: "donor",
                    staff_role: null,
                    is_tenant_admin: false,
                    updated_at: "2026-11-01T00:00:00Z",
                  },
                ],
          );
        }

        assert.strictEqual(session, "donor");
        assert.strictEqual(
          url.pathname,
          "/rest/v1/rpc/react_to_ministry_update",
        );

        const scope = {
          tenantId: request.headers.get("x-asym-tenant"),
          assignmentId: request.headers.get("x-asym-assignment"),
        };

        assert.deepStrictEqual(scope, {
          tenantId: TENANT_ID,
          assignmentId: DONOR_ASSIGNMENT_ID,
        });
        scopes.push(scope);
        requestRpc(url.pathname.slice("/rest/v1/rpc/".length), body);

        return rpcResult.error === null
          ? Response.json(rpcResult.data)
          : Response.json(rpcResult.error, { status: 400 });
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
  );

  return { from, readUser, requestRpc, scopes };
}

function invoke(handler: MutationHandler) {
  const request = new NextRequest(reactionUrl, {
    headers: { "x-asym-role-class": "donor" },
  });

  request.cookies.set("__Host-sb-proj-auth-token", sessionCookie());

  return withRequestStore(request, () =>
    runWithOperationResources(
      {
        createAuditLogger,
        getAdminClient: getAdminClientMock,
      },
      () =>
        handler(request, {
          params: Promise.resolve({ postId: POST_ID }),
        }),
    ),
  );
}

const mutationCases: {
  label: string;
  handler: MutationHandler;
  kind: "like" | "unlike" | "pray" | "unpray";
  notFoundMessage: string;
}[] = [
  {
    label: "like",
    handler: likePost,
    kind: "like",
    notFoundMessage: "Post not found",
  },
  {
    label: "unlike",
    handler: unlikePost,
    kind: "unlike",
    notFoundMessage: "Post not found",
  },
  {
    label: "pray",
    handler: prayForPost,
    kind: "pray",
    notFoundMessage: "Post not found",
  },
  {
    label: "unpray",
    handler: unprayForPost,
    kind: "unpray",
    notFoundMessage: "Post not found",
  },
];

const deniedCases: {
  label: string;
  options: RequestClientOptions;
  status: number;
  error: string;
}[] = [
  {
    label: "unauthenticated",
    options: { session: "signed-out" },
    status: 401,
    error: "Unauthorized",
  },
  {
    label: "no resolved assignment",
    options: { session: "no-assignment" },
    status: 401,
    error: "Unauthorized",
  },
  {
    label: "cross-tenant post",
    options: {
      rpcResult: { data: null, error: { code: "P0002", message: "not found" } },
    },
    status: 404,
    error: "Post not found",
  },
  {
    label: "forbidden caller",
    options: {
      rpcResult: { data: null, error: { code: "42501", message: "denied" } },
    },
    status: 403,
    error: "Forbidden",
  },
];

describe("reaction routes", () => {
  it.each(["donor", "missionary"])(
    "offers the two acknowledgements ADR-0129 keeps, and no fire, in the %s app",
    (app) => {
      const routes = readdirSync(`apps/${app}/app/api/posts/[postId]`);

      expect(routes).toEqual(expect.arrayContaining(["like", "prayer"]));
      expect(routes).not.toContain("fire");
    },
  );
});

describe("donor reaction route handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    assert.deepStrictEqual(failures.splice(0), []);
  });

  it.each(mutationCases)(
    "$label calls react_to_ministry_update on the caller session client without an admin client, and revalidates only the post's own tag",
    async ({ handler, kind }) => {
      const requestClient = mockRequestClient({
        rpcResult: { data: { applied: true }, error: null },
      });

      const response = await invoke(handler);

      await expect(response.json()).resolves.toEqual({
        success: true,
        applied: true,
      });
      expect(response.status).toBe(200);
      expect(requestClient.readUser).toHaveBeenCalledOnce();
      expect(
        sessionCookiePolicyForRequest(new NextRequest(reactionUrl))?.name,
      ).toMatch(/^(?:__Host-)?sb-[^.]+-auth-token$/);
      expect(requestClient.scopes).toEqual([
        { tenantId: TENANT_ID, assignmentId: DONOR_ASSIGNMENT_ID },
      ]);
      expect(requestClient.from).not.toHaveBeenCalled();
      expect(getAdminClientMock).not.toHaveBeenCalled();
      expect(requestClient.requestRpc).toHaveBeenCalledExactlyOnceWith(
        "react_to_ministry_update",
        {
          p_tenant_id: TENANT_ID,
          p_post_id: POST_ID,
          p_kind: kind,
        },
      );
      expect(revalidateTagMock.mock.calls).toEqual([
        [`post:${POST_ID}`, "max"],
      ]);
    },
  );

  it.each(
    mutationCases.flatMap((mutation) =>
      deniedCases.map((denial) => ({ mutation, denial })),
    ),
  )(
    "$mutation.label denies $denial.label without obtaining an admin client",
    async ({ mutation, denial }) => {
      mockRequestClient(denial.options);

      const response = await invoke(mutation.handler);

      await expect(response.json()).resolves.toMatchObject({
        error: denial.error,
      });
      expect(response.status).toBe(denial.status);
      expect(getAdminClientMock).not.toHaveBeenCalled();
      expect(revalidateTagMock).not.toHaveBeenCalled();
    },
  );

  it.each(mutationCases)(
    "$label preserves an unapplied result without revalidating",
    async ({ handler }) => {
      const requestClient = mockRequestClient({
        rpcResult: { data: { applied: false }, error: null },
      });

      const response = await invoke(handler);

      await expect(response.json()).resolves.toEqual({
        success: true,
        applied: false,
      });
      expect(response.status).toBe(200);
      expect(getAdminClientMock).not.toHaveBeenCalled();
      expect(requestClient.requestRpc).toHaveBeenCalledOnce();
      expect(revalidateTagMock).not.toHaveBeenCalled();
    },
  );

  it.each(mutationCases)(
    "$label preserves the atomic RPC not-found response",
    async ({ handler, notFoundMessage }) => {
      const requestClient = mockRequestClient({
        rpcResult: { data: null, error: { code: "P0002" } },
      });

      const response = await invoke(handler);

      await expect(response.json()).resolves.toMatchObject({
        error: notFoundMessage,
      });
      expect(response.status).toBe(404);
      expect(getAdminClientMock).not.toHaveBeenCalled();
      expect(requestClient.requestRpc).toHaveBeenCalledOnce();
      expect(revalidateTagMock).not.toHaveBeenCalled();
    },
  );

  it("returns the adapter-owned like failure copy for a non-P0002 RPC error", async () => {
    const requestClient = mockRequestClient({
      rpcResult: {
        data: null,
        error: { code: "XX000", message: "database exploded" },
      },
    });

    const response = await invoke(likePost);

    await expect(response.json()).resolves.toMatchObject({
      error: "Failed to register like",
    });
    expect(response.status).toBe(500);
    expect(getAdminClientMock).not.toHaveBeenCalled();
    expect(requestClient.requestRpc).toHaveBeenCalledOnce();
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });
});
