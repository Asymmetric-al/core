import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAuthContextMock, session } = vi.hoisted(() => ({
  getAuthContextMock: vi.fn(),
  session: { client: null as unknown },
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requireRole: vi.fn(),
  requireCapability: vi.fn(),
  requireTenantAdministrator: vi.fn(),
  requireRoleClass: vi.fn(),
  requireAuth: () => undefined,
  requestScopeOf: (ctx: { tenantId: string }) => ({
    tenantId: ctx.tenantId,
    assignmentId: "assignment-1",
  }),
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createRequestSessionClient: async () => session.client,
  }),
);

import { PATCH } from "../../../../packages/api/src/admin/comments/comment";
import { GET } from "../../../../packages/api/src/admin/comments/index";

const TENANT_A = "00000000-0000-0000-0000-0000000000aa";

const D18 =
  "(D-18: AL-2677 WP4b Wave 3: comments are read and changed on the caller's session)";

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

function authorRow(overrides: Record<string, unknown> = {}) {
  return {
    user_id: "author",
    profile_id: "author-profile",
    first_name: "Ada",
    last_name: "Lovelace",
    full_name: "Ada Lovelace",
    avatar_url: null,
    ...overrides,
  };
}

function commentsQuery(rows: unknown[]) {
  const query: Record<string, ReturnType<typeof vi.fn>> & {
    then?: PromiseLike<{
      data: unknown[];
      error: null;
      count: number;
    }>["then"];
  } = {};

  const returnQuery = () => query;

  const then: PromiseLike<{
    data: unknown[];
    error: null;
    count: number;
  }>["then"] = (onFulfilled, onRejected) =>
    Promise.resolve({ data: rows, error: null, count: rows.length }).then(
      onFulfilled,
      onRejected,
    );

  Object.assign(query, {
    select: vi.fn(returnQuery),
    eq: vi.fn(returnQuery),
    order: vi.fn(returnQuery),
    range: vi.fn(returnQuery),
    then,
  });

  return query;
}

function sessionRequest(
  url: string,
  init: ConstructorParameters<typeof NextRequest>[1] = {},
): NextRequest {
  return new NextRequest(url, {
    ...init,
    headers: { ...init.headers, authorization: "Bearer fixture" },
  });
}

function patchRequest(content: string): NextRequest {
  return sessionRequest("http://localhost/api/admin/comments/comment-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }),
  });
}

describe("admin comments tenant isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAuthContextMock.mockResolvedValue(authContext(TENANT_A));
  });

  it.each([
    { full_name: "Ada Byron Lovelace", expected: "Ada Byron Lovelace" },
    { full_name: null, expected: "Ada Lovelace" },
  ])(
    `GET prefers stored full_name with a first/last fallback: $expected ${D18}`,
    async ({ full_name, expected }) => {
      const comments = commentsQuery([{ id: "comment", user_id: "author" }]);

      const rpc = vi.fn(async () => ({
        data: [authorRow({ full_name })],
        error: null,
      }));

      session.client = { from: vi.fn(() => comments), rpc };

      const response = await GET(
        sessionRequest("https://core.example/api/admin/comments"),
      );

      expect(response.status).toBe(200);
      expect(comments.eq).toHaveBeenCalledWith("post.tenant_id", TENANT_A);
      expect(rpc).toHaveBeenCalledWith("admin_comment_authors", {
        p_user_ids: ["author"],
      });
      const body = await response.json();
      expect(body.comments[0].author).toMatchObject({
        id: "author-profile",
        full_name: expected,
      });
    },
  );

  it(`GET reports author lookup errors with a sanitized message instead of returning anonymous authors (AL-2671) ${D18}`, async () => {
    const comments = commentsQuery([{ id: "comment", user_id: "author" }]);
    session.client = {
      from: vi.fn(() => comments),
      rpc: vi.fn(async () => ({
        data: null,
        error: { message: "Could not load authors" },
      })),
    };

    const response = await GET(
      sessionRequest("https://core.example/api/admin/comments"),
    );

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({
      error: "Failed to load comment authors.",
    });
    expect(JSON.stringify(body)).not.toContain("Could not load authors");
    expect(comments.eq).toHaveBeenCalledWith("post.tenant_id", TENANT_A);
  });

  it(`PATCH answers 404 when the command finds no comment in the caller's tenant ${D18}`, async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: { code: "P0002", message: "Comment not found." },
    }));

    session.client = { rpc };

    const response = await PATCH(patchRequest("  Edited comment  "), {
      params: Promise.resolve({ commentId: "comment-1" }),
    });

    expect(response.status).toBe(404);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("refuses a malformed comment author before looking up profiles", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { id: "c-1", user_id: 17, content: "Edited" },
      error: null,
    });

    session.client = { rpc };

    const response = await PATCH(patchRequest("Edited"), {
      params: Promise.resolve({ commentId: "c-1" }),
    });

    expect(response.status).toBe(500);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it(`PATCH sends the caller's tenant and the edited content to update_admin_post_comment ${D18}`, async () => {
    const rpc = vi.fn(async (name: string) =>
      name === "update_admin_post_comment"
        ? {
            data: {
              id: "comment-1",
              content: "Edited comment",
              user_id: "author",
            },
            error: null,
          }
        : { data: [authorRow()], error: null },
    );

    session.client = { rpc };

    const response = await PATCH(patchRequest("  Edited comment  "), {
      params: Promise.resolve({ commentId: "comment-1" }),
    });

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("update_admin_post_comment", {
      p_tenant_id: TENANT_A,
      p_comment_id: "comment-1",
      p_content: "  Edited comment  ",
    });
    expect((await response.json()).comment).toMatchObject({
      id: "comment-1",
      content: "Edited comment",
      author: { id: "author-profile", full_name: "Ada Lovelace" },
    });
  });

  it(`GET applies tenant filter in the query before pagination ${D18}`, async () => {
    const query = commentsQuery([
      { id: "c-a1", post: { tenant_id: TENANT_A, id: "p1" } },
      { id: "c-a2", post: { tenant_id: TENANT_A, id: "p2" } },
    ]);

    session.client = { from: vi.fn(() => query), rpc: vi.fn() };

    const response = await GET(
      sessionRequest("http://localhost/api/admin/comments?limit=2&offset=0"),
    );

    expect(response.status).toBe(200);
    expect(query.eq).toHaveBeenCalledWith("post.tenant_id", TENANT_A);
    expect(String(query.select.mock.calls[0]?.[0])).toContain("!inner");
    const body = (await response.json()) as { comments: { id: string }[] };
    expect(body.comments.map((c) => c.id)).toEqual(["c-a1", "c-a2"]);
  });

  it(`names the composite key in the reader's post embed, never the single-column key, so that key can be dropped later (WP7 1d, item 7a; red: posts!post_id) ${D18}`, async () => {
    const query = commentsQuery([]);
    session.client = { from: vi.fn(() => query), rpc: vi.fn() };

    await GET(sessionRequest("http://localhost/api/admin/comments?limit=5"));

    const embeds = query.select.mock.calls
      .map(([select]) => String(select))
      .filter((select) => select.includes("post:"));

    expect(embeds).toHaveLength(1);
    expect(embeds[0]).toContain("posts!post_comments_same_tenant_post_fkey");
    expect(embeds[0]).not.toContain("posts!post_id");
  });

  it(`suppresses custody /api/media/ avatar URLs on comment authors in both GET and PATCH moderation responses ${D18}`, async () => {
    const custodyAvatar = "/api/media/11111111-1111-4111-8111-111111111111";

    const authors = vi.fn(async () => ({
      data: [authorRow({ avatar_url: custodyAvatar })],
      error: null,
    }));

    session.client = {
      from: vi.fn(() => commentsQuery([{ id: "c-1", user_id: "author" }])),
      rpc: authors,
    };

    const getRes = await GET(
      sessionRequest("https://core.example/api/admin/comments"),
    );

    expect(getRes.status).toBe(200);

    const getBody = (await getRes.json()) as {
      comments: { author: { avatar_url: string | null } | null }[];
    };

    expect(getBody.comments[0]?.author?.avatar_url).toBeNull();

    session.client = {
      rpc: vi.fn(async (name: string) =>
        name === "update_admin_post_comment"
          ? {
              data: { id: "c-1", content: "Edited", user_id: "author" },
              error: null,
            }
          : await authors(),
      ),
    };

    const patchRes = await PATCH(patchRequest("Edited"), {
      params: Promise.resolve({ commentId: "c-1" }),
    });

    expect(patchRes.status).toBe(200);

    const patchBody = (await patchRes.json()) as {
      comment: { author: { avatar_url: string | null } | null };
    };

    expect(patchBody.comment.author?.avatar_url).toBeNull();
  });
});
