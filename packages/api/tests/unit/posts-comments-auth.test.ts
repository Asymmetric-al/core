import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET, POST } from "../../src/posts/comments";

import type * as AuthContext from "@asym/auth/context";

/**
 * TDD — finding 06 Gap 3: posts/comments GET reads post_comments (+ joined
 * profiles) via the user-scoped client with no explicit auth call. Add an
 * explicit auth check rather than relying on RLS alone.
 *
 * WP2b, first release (AL-2675; plan 5.4): the caller is now resolved through
 * `getAuthContext`, so that the session client sends the tenant and
 * assignment the resolver selected. The two original assertions are kept as
 * they were, on that seam.
 */

const { createClientMock, getAuthContextMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
  getAuthContextMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: createClientMock,
}));

vi.mock("@asym/auth/context", async () => {
  const actual =
    await vi.importActual<typeof AuthContext>("@asym/auth/context");

  return { ...actual, getAuthContext: getAuthContextMock };
});

const cookiePolicySchema = z.object({ name: z.string() });

const TENANT = "00000000-0000-0000-0000-000000000002";
const ASSIGNMENT = "00000000-0000-4000-8000-000000000152";
const POST_ID = "00000000-0000-4000-8000-0000000000a1";

function ctx(postId = POST_ID) {
  return { params: Promise.resolve({ postId }) };
}

const request = new NextRequest(
  `https://example.com/api/posts/${POST_ID}/comments`,
);

function signedIn(userId: string | null) {
  getAuthContextMock.mockResolvedValue(
    userId
      ? {
          isAuthenticated: true,
          userId,
          email: null,
          tenantId: TENANT,
          role: "missionary",
          memberships: [
            {
              tenantId: TENANT,
              role: "missionary",
              staffRole: null,
              isActive: true,
              isTenantAdmin: false,
            },
          ],
          assignment: {
            assignmentId: ASSIGNMENT,
            userId,
            tenantId: TENANT,
            revision: "1",
            membershipRole: "missionary",
            staffRole: null,
            isTenantAdmin: false,
          },
          assignmentDenial: null,
          profileId: "profile-1",
        }
      : {
          isAuthenticated: false,
          userId: null,
          email: null,
          tenantId: null,
          role: null,
          memberships: [],
          assignment: null,
          assignmentDenial: null,
          profileId: null,
        },
  );
}

function mockClient() {
  const order = vi.fn().mockResolvedValue({ data: [], error: null });

  const maybeSingle = vi
    .fn()
    .mockResolvedValue({ data: { id: POST_ID }, error: null });

  const eq: ReturnType<typeof vi.fn> = vi.fn(() => ({
    eq,
    order,
    maybeSingle,
  }));

  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  createClientMock.mockResolvedValue({ from, rpc });

  return { from, rpc };
}

describe("posts/comments GET — explicit auth check (finding 06 Gap 3)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 for an unauthenticated caller and never queries comments", async () => {
    signedIn(null);
    const { from } = mockClient();
    const res = await GET(request, ctx());
    expect(res.status).toBe(401);
    expect(from).not.toHaveBeenCalled();
  });

  it("returns comments for an authenticated caller (feature still works; AL-2671: through post_comments_for_reader, not the comment rows)", async () => {
    signedIn("user-1");
    const { from, rpc } = mockClient();
    const res = await GET(request, ctx());
    expect(res.status).toBe(200);
    expect(from).toHaveBeenCalledWith("posts");
    expect(from).not.toHaveBeenCalledWith("post_comments");
    expect(rpc).toHaveBeenCalledWith("post_comments_for_reader", {
      p_post_id: POST_ID,
    });
  });

  it("reads with a session client that sends the resolved tenant and assignment (D-18, AL-2671 N6 PR 1: the client names its cookie from the request's own address)", async () => {
    signedIn("user-1");
    mockClient();
    await GET(request, ctx());
    expect(getAuthContextMock).toHaveBeenCalledWith(request);
    expect(createClientMock).toHaveBeenCalledOnce();
    const firstCall = createClientMock.mock.calls[0];
    expect(firstCall?.[0]).toEqual({
      tenantId: TENANT,
      assignmentId: ASSIGNMENT,
    });
    expect(firstCall?.[1]).toEqual({});
    expect(cookiePolicySchema.parse(firstCall?.[2]).name).toMatch(
      /^(?:__Host-)?sb-[^.]+-auth-token$/,
    );
  });
});

describe("posts/comments POST — read-only demo no-op", () => {
  it("returns the demo no-op payload without writing a comment", async () => {
    const res = await POST(request, ctx());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      success: true,
      readOnlyDemo: true,
    });
    expect(createClientMock).not.toHaveBeenCalled();
  });
});
