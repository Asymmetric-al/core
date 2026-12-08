import { type NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAdminClientMock, getAuthContextMock } = vi.hoisted(() => ({
  getAdminClientMock: vi.fn(),
  getAuthContextMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requireRole: vi.fn(),
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: vi.fn(),
  requireTenantAdministrator: vi.fn(),
  requireRoleClass: vi.fn(),
  requireAuth: () => undefined,
}));

import { PATCH } from "../../../../packages/api/src/admin/comments/comment";
import { GET } from "../../../../packages/api/src/admin/comments/index";
import { TENANT_MEMBER_PAGE_SIZE } from "../../../../packages/api/src/shared/tenant-members";
import { memberPages, memberRow } from "../../../fixtures/fake-service-client";

const TENANT_A = "00000000-0000-0000-0000-0000000000aa";
const TENANT_B = "00000000-0000-0000-0000-0000000000bb";

function authContext(tenantId: string) {
  return {
    userId: "user-1",
    tenantId,
    role: "admin",
    memberships: [],
    profileId: "prof-1",
    isAuthenticated: true as const,
  };
}

/** The author's membership in tenant A, by login (AL-2675). */
const authorMembership = vi.fn(
  memberPages([memberRow({ profileId: "author", userId: "author" })]),
);

describe("admin comments tenant isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAuthContextMock.mockResolvedValue(authContext(TENANT_A));
  });

  it.each([
    { full_name: "Ada Byron Lovelace", expected: "Ada Byron Lovelace" },
    { full_name: null, expected: "Ada Lovelace" },
  ])(
    "GET prefers stored full_name with a first/last fallback: $expected",
    async ({ full_name, expected }) => {
      const comments = {
        select: vi.fn(),
        eq: vi.fn(),
        order: vi.fn(),
        range: vi.fn().mockResolvedValue({
          data: [{ id: "comment", user_id: "author" }],
          error: null,
          count: 1,
        }),
      };
      comments.select.mockReturnValue(comments);
      comments.eq.mockReturnValue(comments);
      comments.order.mockReturnValue(comments);
      const profiles = {
        select: vi.fn(),
        eq: vi.fn(),
        in: vi.fn().mockResolvedValue({
          data: [
            {
              id: "author",
              first_name: "Ada",
              last_name: "Lovelace",
              full_name,
              avatar_url: null,
            },
          ],
          error: null,
        }),
      };
      profiles.select.mockReturnValue(profiles);
      profiles.eq.mockReturnValue(profiles);
      getAdminClientMock.mockReturnValue({
        client: {
          from: vi.fn((table: string) =>
            table === "post_comments" ? comments : profiles,
          ),
          rpc: authorMembership,
        },
        error: null,
      });
      const response = await GET(
        new Request("https://core.example/api/admin/comments") as NextRequest,
      );
      expect(response.status).toBe(200);
      expect(comments.eq).toHaveBeenCalledWith("post.tenant_id", TENANT_A);
      expect(profiles.select).toHaveBeenCalledWith(
        "id, first_name, last_name, full_name, avatar_url",
      );
      // AL-2675 (WP2a sweep; NR-68): an author is shown when their login
      // holds a membership in this tenant (revoked ones too: the comment
      // remains), read through tenant_member_profiles; profiles are read by
      // id alone, never filtered on the profile's tenant column.
      expect(authorMembership).toHaveBeenCalledWith("tenant_member_profiles", {
        p_tenant_id: TENANT_A,
        p_profile_ids: null,
        p_user_ids: ["author"],
        p_include_revoked: true,
        p_role: null,
        p_tenant_admin: null,
        p_after_membership_id: null,
        p_limit: TENANT_MEMBER_PAGE_SIZE,
      });
      expect(profiles.eq).not.toHaveBeenCalled();
      expect(profiles.in).toHaveBeenCalledWith("id", ["author"]);
      const body = await response.json();
      expect(body.comments[0].author.full_name).toBe(expected);
    },
  );

  it("GET reports profile lookup errors instead of returning anonymous authors", async () => {
    const comments = {
      select: vi.fn(),
      eq: vi.fn(),
      order: vi.fn(),
      range: vi.fn().mockResolvedValue({
        data: [{ id: "comment", user_id: "author" }],
        error: null,
        count: 1,
      }),
    };
    comments.select.mockReturnValue(comments);
    comments.eq.mockReturnValue(comments);
    comments.order.mockReturnValue(comments);
    const profiles = {
      select: vi.fn(),
      eq: vi.fn(),
      in: vi.fn().mockResolvedValue({
        data: null,
        error: { message: "Could not load authors" },
      }),
    };
    profiles.select.mockReturnValue(profiles);
    profiles.eq.mockReturnValue(profiles);
    getAdminClientMock.mockReturnValue({
      client: {
        from: vi.fn((table: string) =>
          table === "post_comments" ? comments : profiles,
        ),
        rpc: authorMembership,
      },
      error: null,
    });

    const response = await GET(
      new Request("https://core.example/api/admin/comments") as NextRequest,
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Could not load authors" });
    expect(comments.eq).toHaveBeenCalledWith("post.tenant_id", TENANT_A);
    // One membership read: its page, then the empty page that ends it
    // (council round 2 on WP2a, R2).
    expect(authorMembership).toHaveBeenCalledTimes(2);
    expect(profiles.eq).not.toHaveBeenCalled();
  });

  async function patchComment(tenantId: string) {
    const comment = { id: "comment-1", post: { tenant_id: tenantId } };
    const single = async () => ({ data: comment, error: null });
    const update = vi.fn(() => ({
      eq: () => ({ select: () => ({ single }) }),
    }));
    getAdminClientMock.mockReturnValue({
      client: {
        from: () => ({ select: () => ({ eq: () => ({ single }) }), update }),
      },
      error: null,
    });

    const request = new Request("http://localhost/api/admin/comments/c1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "  Edited comment  " }),
    }) as NextRequest;

    const response = await PATCH(request, {
      params: Promise.resolve({ commentId: "comment-1" }),
    });

    return { response, update };
  }

  it("PATCH returns 404 when comment belongs to another tenant", async () => {
    const { response, update } = await patchComment(TENANT_B);
    expect(
      update,
      "another tenant's comment must never be updated",
    ).not.toHaveBeenCalled();
    expect(response.status).toBe(404);
  });

  it("PATCH updates a comment in the caller's tenant with trimmed content", async () => {
    const { response, update } = await patchComment(TENANT_A);
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ content: "Edited comment" }),
    );
  });

  it("GET applies tenant filter in the query before pagination", async () => {
    const query: {
      select: ReturnType<typeof vi.fn>;
      eq: ReturnType<typeof vi.fn>;
      order: ReturnType<typeof vi.fn>;
      range: ReturnType<typeof vi.fn>;
      then?: PromiseLike<{ data: unknown; error: null }>["then"];
    } = {
      select: vi.fn(function selectFn() {
        return query;
      }),
      eq: vi.fn(function eqFn() {
        return query;
      }),
      order: vi.fn(function orderFn() {
        return query;
      }),
      range: vi.fn(function rangeFn() {
        return query;
      }),
    };
    query.then = (onFulfilled, onRejected) =>
      Promise.resolve({
        data: [
          { id: "c-a1", post: { tenant_id: TENANT_A, id: "p1" } },
          { id: "c-a2", post: { tenant_id: TENANT_A, id: "p2" } },
        ],
        error: null,
      }).then(onFulfilled, onRejected);

    const from = vi.fn().mockReturnValue(query);
    getAdminClientMock.mockReturnValue({
      client: { from, rpc: vi.fn() },
      error: null,
    });

    const request = new Request(
      "http://localhost/api/admin/comments?limit=2&offset=0",
    ) as NextRequest;

    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(query.eq).toHaveBeenCalledWith("post.tenant_id", TENANT_A);
    expect(String(query.select.mock.calls[0]?.[0])).toContain("!inner");
    const body = (await response.json()) as { comments: { id: string }[] };
    expect(body.comments).toHaveLength(2);
    expect(body.comments.map((c) => c.id)).toEqual(["c-a1", "c-a2"]);
  });

  it("names the composite key in both readers' post embeds, never the single-column key, so that key can be dropped later (WP7 1d, item 7a; red: posts!post_id)", async () => {
    const selects: string[] = [];
    const chain: Record<string, ReturnType<typeof vi.fn>> = {};
    for (const name of ["select", "eq", "order", "range", "in", "single"])
      chain[name] = vi.fn((...args: unknown[]) => {
        if (name === "select") selects.push(String(args[0]));
        return name === "range" || name === "single"
          ? Promise.resolve({ data: null, error: null, count: 0 })
          : chain;
      });
    getAdminClientMock.mockReturnValue({
      client: { from: () => chain },
      error: null,
    });
    await GET(
      new Request(
        "http://localhost/api/admin/comments?limit=5",
      ) as unknown as NextRequest,
    );
    await PATCH(
      new Request("http://localhost/api/admin/comments/comment-1", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "Edited" }),
      }) as unknown as NextRequest,
      { params: Promise.resolve({ commentId: "comment-1" }) },
    );
    const embeds = selects.filter((select) => select.includes("post:"));
    expect(embeds).toHaveLength(2);
    for (const select of embeds) {
      expect(select).toContain("posts!post_comments_same_tenant_post_fkey");
      expect(select).not.toContain("posts!post_id");
    }
  });

  it("suppresses custody /api/media/ avatar URLs on comment authors in both GET and PATCH moderation responses", async () => {
    const custodyAvatar = "/api/media/11111111-1111-4111-8111-111111111111";
    const commentsGet = {
      select: vi.fn(),
      eq: vi.fn(),
      order: vi.fn(),
      range: vi.fn().mockResolvedValue({
        data: [{ id: "c-1", user_id: "author" }],
        error: null,
        count: 1,
      }),
    };
    commentsGet.select.mockReturnValue(commentsGet);
    commentsGet.eq.mockReturnValue(commentsGet);
    commentsGet.order.mockReturnValue(commentsGet);
    const profiles = {
      select: vi.fn(),
      in: vi.fn().mockResolvedValue({
        data: [
          {
            id: "author",
            first_name: "Ada",
            last_name: "Lovelace",
            full_name: "Ada Lovelace",
            avatar_url: custodyAvatar,
          },
        ],
        error: null,
      }),
    };
    profiles.select.mockReturnValue(profiles);
    getAdminClientMock.mockReturnValue({
      client: {
        from: vi.fn((table: string) =>
          table === "post_comments" ? commentsGet : profiles,
        ),
        rpc: authorMembership,
      },
      error: null,
    });
    const getRes = await GET(
      new Request("https://core.example/api/admin/comments") as NextRequest,
    );
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      comments: Array<{ author: { avatar_url: string | null } | null }>;
    };
    expect(getBody.comments[0]?.author?.avatar_url).toBeNull();

    let call = 0;
    const commentsPatch = {
      select: vi.fn(),
      update: vi.fn(),
      eq: vi.fn(),
      single: vi.fn().mockImplementation(async () => {
        call += 1;
        if (call === 1) {
          return {
            data: { id: "c-1", post: { tenant_id: TENANT_A } },
            error: null,
          };
        }
        return {
          data: {
            id: "c-1",
            content: "Edited",
            author: {
              id: "author",
              first_name: "Ada",
              last_name: "Lovelace",
              full_name: "Ada Lovelace",
              avatar_url: custodyAvatar,
            },
          },
          error: null,
        };
      }),
    };
    commentsPatch.select.mockReturnValue(commentsPatch);
    commentsPatch.update.mockReturnValue(commentsPatch);
    commentsPatch.eq.mockReturnValue(commentsPatch);
    getAdminClientMock.mockReturnValue({
      client: { from: vi.fn(() => commentsPatch), rpc: vi.fn() },
      error: null,
    });
    const patchRes = await PATCH(
      new Request("https://core.example/api/admin/comments/c-1", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "Edited" }),
      }) as NextRequest,
      { params: Promise.resolve({ commentId: "c-1" }) },
    );
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as {
      comment: { author: { avatar_url: string | null } | null };
    };
    expect(patchBody.comment.author?.avatar_url).toBeNull();
  });
});
