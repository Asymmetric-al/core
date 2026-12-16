import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DELETE as unfirePost,
  POST as firePost,
} from "../../packages/api/src/posts/fire";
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
const {
  createClientMock,
  getAdminClientMock,
  getAuthContextMock,
  revalidateTagMock,
} = vi.hoisted(() => ({
  createClientMock: vi.fn(),
  getAdminClientMock: vi.fn(),
  getAuthContextMock: vi.fn(),
  revalidateTagMock: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: createClientMock,
}));

vi.mock("@asym/database/supabase/admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/database/supabase/admin")>()),
  getAdminClient: getAdminClientMock,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record exact post tag and profile invalidations, including zero calls on denial and no-op writes, without a live Next incremental cache.
vi.mock("next/cache", () => ({
  revalidateTag: revalidateTagMock,
}));

const POST_ID = "00000000-0000-4000-8000-000000000001";
const TENANT_ID = "tenant-1";
const DONOR_ASSIGNMENT_ID = "00000000-0000-4000-8000-0000000000d1";
const USER_ID = "user-1";
const SESSION_COOKIE = "__Host-sb-proj-auth-token=base64-e30";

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
  getAuthContextMock.mockResolvedValue({
    userId: session === "signed-out" ? null : USER_ID,
    email: null,
    tenantId: session === "donor" ? TENANT_ID : null,
    role: session === "donor" ? "donor" : null,
    memberships:
      session === "donor"
        ? [
            {
              tenantId: TENANT_ID,
              role: "donor",
              staffRole: null,
              isActive: true,
            },
          ]
        : [],
    // The donor row the resolver selected (WP2b, AL-2675).
    assignment:
      session === "donor"
        ? {
            assignmentId: DONOR_ASSIGNMENT_ID,
            userId: USER_ID,
            tenantId: TENANT_ID,
            revision: "1",
            membershipRole: "donor",
            staffRole: null,
            isTenantAdmin: false,
          }
        : null,
    profileId: session === "signed-out" ? null : "profile-1",
    isAuthenticated: session === "donor",
  });
  const requestRpc = vi.fn().mockResolvedValue(rpcResult);

  const from = vi.fn((table: string) => {
    throw new Error(`Unexpected table: ${table}`);
  });

  createClientMock.mockResolvedValue({
    from,
    rpc: requestRpc,
  });

  return {
    from,
    requestRpc,
  };
}

function invoke(handler: MutationHandler) {
  const request = new NextRequest(
    `https://example.test/api/posts/${POST_ID}/reaction`,
    { headers: { cookie: SESSION_COOKIE } },
  );

  return handler(request, {
    params: Promise.resolve({ postId: POST_ID }),
  });
}

const mutationCases: {
  label: string;
  handler: MutationHandler;
  kind: "like" | "unlike" | "pray" | "unpray" | "fire" | "unfire";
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
  {
    label: "fire",
    handler: firePost,
    kind: "fire",
    notFoundMessage: "Post not found",
  },
  {
    label: "unfire",
    handler: unfirePost,
    kind: "unfire",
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

describe("donor reaction route handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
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
      expect(getAuthContextMock).toHaveBeenCalledOnce();

      const cookieName: unknown = expect.stringMatching(
        /^(?:__Host-)?sb-[^.]+-auth-token$/,
      );

      expect(createClientMock).toHaveBeenCalledWith(
        { tenantId: TENANT_ID, assignmentId: DONOR_ASSIGNMENT_ID },
        {},
        expect.objectContaining({
          name: cookieName,
        }),
      );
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
