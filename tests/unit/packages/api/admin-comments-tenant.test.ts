import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "../../../../packages/api/src/admin/comments/comment";
import { GET } from "../../../../packages/api/src/admin/comments/index";

import { administrator, callerFetch } from "./admin/organization-funds-fixture";
import { jsonObjectSchema } from "../../../../packages/database/types/json";

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

const TENANT_A = "00000000-0000-0000-0000-0000000000aa";

const D18 =
  "(D-18: AL-2677 WP4b Wave 3: comments are read and changed on the caller's session)";

const caller = { ...administrator, tenantId: TENANT_A };

type CommentSession = {
  from?: () => ReturnType<typeof commentsQuery>;
  rpc: (
    name: string,
    args: import("@asym/database/types").JsonObject,
  ) => Promise<{ data: unknown; error: unknown }> | undefined;
};

let sessionClient: CommentSession | undefined;

async function handleComments(url: URL, request: Request) {
  const client = sessionClient;

  if (!client) {
    throw new Error("Missing comment session");
  }

  if (
    url.pathname === "/rest/v1/post_comments" &&
    request.method === "GET" &&
    client.from
  ) {
    const query = client.from();
    query.select(url.searchParams.get("select") ?? "");

    for (const [key, value] of url.searchParams) {
      if (value.startsWith("eq.")) {
        query.eq(key, value.slice(3));
      } else if (!["order", "select", "limit", "offset"].includes(key)) {
        throw new Error(`Unexpected comments filter ${key}`);
      }
    }

    const { data, count } = query;

    return Response.json(data, { headers: { "content-range": `*/${count}` } });
  }

  if (
    request.method !== "POST" ||
    ![
      "/rest/v1/rpc/admin_comment_authors",
      "/rest/v1/rpc/update_admin_post_comment",
    ].includes(url.pathname)
  ) {
    throw new Error(`Unexpected comments request ${url.pathname}`);
  }

  const args = jsonObjectSchema.parse(await request.json());
  const result = await client.rpc(url.pathname.slice(13), args);

  if (!result) {
    throw new Error(`Unconfigured comments RPC ${url.pathname}`);
  }

  return Response.json(result.error ?? result.data, {
    status: result.error === null ? 200 : 400,
  });
}

function authorRow(
  overrides: { full_name?: string | null; avatar_url?: string | null } = {},
) {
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
  return {
    data: rows,
    count: rows.length,
    select: vi.fn<(_columns: string) => void>(),
    eq: vi.fn<(_column: string, _value: string) => void>(),
  };
}

function sessionRequest(
  url: string,
  init: ConstructorParameters<typeof NextRequest>[1] = {},
): NextRequest {
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer fixture");
  headers.set("x-asym-role-class", caller.role);

  return new NextRequest(url, {
    ...init,
    headers,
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
    sessionClient = undefined;
    vi.stubGlobal("fetch", checkedFetch(callerFetch(caller, handleComments)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    const rejected = transportFailures.splice(0);

    if (rejected.length > 0) {
      throw new AggregateError(rejected, "Unexpected offline request");
    }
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

      sessionClient = { from: vi.fn(() => comments), rpc };

      const response = await GET(
        sessionRequest("https://core.example/api/admin/comments"),
      );

      expect(response.status).toBe(200);
      expect(comments.eq).toHaveBeenCalledWith("post.tenant_id", TENANT_A);
      expect(rpc).toHaveBeenCalledWith("admin_comment_authors", {
        p_user_ids: ["author"],
      });
      await expect(response.json()).resolves.toMatchObject({
        comments: [
          {
            author: {
              id: "author-profile",
              full_name: expected,
            },
          },
        ],
      });
    },
  );

  it(`GET reports author lookup errors with a sanitized message instead of returning anonymous authors (AL-2671) ${D18}`, async () => {
    const comments = commentsQuery([{ id: "comment", user_id: "author" }]);
    sessionClient = {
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
    const body: unknown = await response.json();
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

    sessionClient = { rpc };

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

    sessionClient = { rpc };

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

    sessionClient = { rpc };

    const response = await PATCH(patchRequest("  Edited comment  "), {
      params: Promise.resolve({ commentId: "comment-1" }),
    });

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("update_admin_post_comment", {
      p_tenant_id: TENANT_A,
      p_comment_id: "comment-1",
      p_content: "  Edited comment  ",
    });
    await expect(response.json()).resolves.toMatchObject({
      comment: {
        id: "comment-1",
        content: "Edited comment",
        author: { id: "author-profile", full_name: "Ada Lovelace" },
      },
    });
  });

  it(`GET applies tenant filter in the query before pagination ${D18}`, async () => {
    const query = commentsQuery([
      { id: "c-a1", post: { tenant_id: TENANT_A, id: "p1" } },
      { id: "c-a2", post: { tenant_id: TENANT_A, id: "p2" } },
    ]);

    sessionClient = { from: vi.fn(() => query), rpc: vi.fn() };

    const response = await GET(
      sessionRequest("http://localhost/api/admin/comments?limit=2&offset=0"),
    );

    expect(response.status).toBe(200);
    expect(query.eq).toHaveBeenCalledWith("post.tenant_id", TENANT_A);
    expect(String(query.select.mock.calls[0]?.[0])).toContain("!inner");
    await expect(response.json()).resolves.toMatchObject({
      comments: [{ id: "c-a1" }, { id: "c-a2" }],
    });
  });

  it(`names the composite key in the reader's post embed, never the single-column key, so that key can be dropped later (WP7 1d, item 7a; red: posts!post_id) ${D18}`, async () => {
    const query = commentsQuery([]);
    sessionClient = { from: vi.fn(() => query), rpc: vi.fn() };

    await GET(sessionRequest("http://localhost/api/admin/comments?limit=5"));

    const embeds = query.select.mock.calls
      .map(([select]) => select)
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

    sessionClient = {
      from: vi.fn(() => commentsQuery([{ id: "c-1", user_id: "author" }])),
      rpc: authors,
    };

    const getRes = await GET(
      sessionRequest("https://core.example/api/admin/comments"),
    );

    expect(getRes.status).toBe(200);

    await expect(getRes.json()).resolves.toHaveProperty(
      "comments.0.author.avatar_url",
      null,
    );

    sessionClient = {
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

    await expect(patchRes.json()).resolves.toHaveProperty(
      "comment.author.avatar_url",
      null,
    );
  });
});
