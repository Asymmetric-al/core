import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../../../../packages/api/src/posts/comments";
import type { Json } from "@asym/database/types";

const state = vi.hoisted(() => ({
  selected: [] as string[],
  comments: [] as Record<string, Json>[] | null,
  commentsError: null as { message: string } | null,
  rpcCalls: [] as unknown[][],
  eqs: [] as unknown[][],
  postFound: true,
  postError: null as { code: string; message: string } | null,
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: async () => ({
    userId: "user-viewer",
    tenantId: "tenant-1",
    isAuthenticated: true,
  }),
  requestScopeOf: () => ({
    tenantId: "tenant-1",
    assignmentId: "assignment-1",
  }),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: (columns: string) => {
        state.selected.push(`${table}: ${columns}`);

        const chain = {
          eq: (column: string, value: unknown) => {
            state.eqs.push([table, column, value]);

            return chain;
          },
          maybeSingle: async () =>
            state.postError
              ? { data: null, error: state.postError }
              : { data: state.postFound ? { id: "found" } : null, error: null },
        };

        return chain;
      },
    }),
    rpc: async (...args: unknown[]) => {
      state.rpcCalls.push(args);

      return { data: state.comments, error: state.commentsError };
    },
  }),
}));

const POST = "50000000-0000-0000-0000-000000000001";

async function get() {
  const response = await GET(
    new NextRequest(`http://localhost/api/posts/${POST}/comments`),
    { params: Promise.resolve({ postId: POST }) },
  );

  const body: unknown = await response.json();

  return { status: response.status, body };
}

const row = (
  id: string,
  content: string,
  author_name: string | null,
  author_avatar_url: string | null,
) => ({
  id,
  post_id: POST,
  parent_id: null,
  content,
  created_at: "2026-11-19T00:00:00Z",
  updated_at: null,
  author_name,
  author_avatar_url,
});

beforeEach(() => {
  state.selected = [];
  state.rpcCalls = [];
  state.commentsError = null;
  state.eqs = [];
  state.postFound = true;
  state.postError = null;
  state.comments = [
    row("c1", "first", "Blair Admin", "https://example.org/a.png"),
    row("c2", "second", null, null),
  ];
});

describe("GET /api/posts/[postId]/comments", () => {
  it("reads the post on the caller's token in the request's organization, then its comments through post_comments_for_reader, reading no comment row and no profile itself (AL-2671)", async () => {
    const { status } = await get();
    expect(status).toBe(200);
    expect(state.selected).toHaveLength(1);
    expect(state.selected[0]).toMatch(/^posts: /);
    expect(state.eqs).toEqual([
      ["posts", "id", POST],
      ["posts", "tenant_id", "tenant-1"],
    ]);
    expect(state.rpcCalls).toEqual([
      ["post_comments_for_reader", { p_post_id: POST }],
    ]);
  });

  it("answers the missing post (404), reading no comments, when the caller cannot read the post on their own token (AL-2680, round 3, R1)", async () => {
    state.postFound = false;
    const { status, body } = await get();
    expect(status).toBe(404);
    expect(body).toEqual({ error: "Post not found" });
    expect(state.rpcCalls).toEqual([]);
  });

  it("answers the missing post for an id that names no post, reading nothing (AL-2680, round 3, R1)", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/posts/not-a-post/comments"),
      { params: Promise.resolve({ postId: "not-a-post" }) },
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Post not found" });
    expect(state.selected).toEqual([]);
    expect(state.rpcCalls).toEqual([]);
  });

  it("fails as a server error with a fixed sentence, not as a missing post or an empty list, when the post cannot be read (AL-2680, round 3, R1)", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);
    state.postError = {
      code: "XX000",
      message: "relation detail from the database",
    };
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toEqual({ error: "Couldn’t read that update’s comments." });
    expect(state.rpcCalls).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ code: "XX000" }),
    );
    log.mockRestore();
  });

  it("gives each comment its author in the screens' shape, by display name and never by login id, with empty names and no avatar when there is no name to show (AL-2671)", async () => {
    const { body } = await get();
    expect(body).toEqual({
      comments: [
        {
          id: "c1",
          post_id: POST,
          parent_id: null,
          content: "first",
          created_at: "2026-11-19T00:00:00Z",
          updated_at: null,
          user: {
            id: null,
            first_name: "Blair Admin",
            last_name: "",
            avatar_url: "https://example.org/a.png",
          },
        },
        {
          id: "c2",
          post_id: POST,
          parent_id: null,
          content: "second",
          created_at: "2026-11-19T00:00:00Z",
          updated_at: null,
          user: { id: null, first_name: "", last_name: "", avatar_url: null },
        },
      ],
    });
  });

  it("answers a comment with no creation time (post_comments.created_at is nullable) with created_at null beside the others, not as a server error for the whole list (AL-2671)", async () => {
    state.comments = [
      row("c1", "first", "Blair Admin", null),
      { ...row("c2", "second", null, null), created_at: null },
    ];
    const { status, body } = await get();
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      comments: [
        { id: "c1", created_at: "2026-11-19T00:00:00Z" },
        { id: "c2", created_at: null },
      ],
    });
  });

  it("preserves a reply's parent and strips any surplus identity fields at the route boundary", async () => {
    state.comments = [
      row("c1", "first", "Member", null),
      {
        ...row("c2", "reply", "Another member", null),
        parent_id: "c1",
        user_id: "private-login",
        author_id: "private-login",
      },
    ];
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      comments: [
        { id: "c1" },
        {
          id: "c2",
          parent_id: "c1",
          user: { id: null, first_name: "Another member" },
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("private-login");
  });

  it("fails as a server error when the comments cannot be read, rather than showing none silently", async () => {
    state.comments = null;
    state.commentsError = { message: "boom" };
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toHaveProperty(
      "error",
      expect.stringMatching(/post_comments_for_reader/),
    );
  });

  it("rejects a missing nullable field anywhere in the thread", async () => {
    const second: Record<string, Json> = row("c2", "reply", null, null);
    delete second.updated_at;
    state.comments = [row("c1", "first", null, null), second];
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toHaveProperty("error", expect.stringMatching(/malformed/));
    expect(body).not.toHaveProperty("comments");
  });

  it("distinguishes a missing list from an empty thread", async () => {
    state.comments = null;
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toHaveProperty("error", expect.stringMatching(/non-array/));
  });

  it("fails as a server error on a malformed row, rather than passing an unchecked field to the screens", async () => {
    state.comments = [row("c1", "first", null, null)];
    const comment = state.comments[0];
    assert.isDefined(comment);
    comment.author_name = 7;
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toHaveProperty("error", expect.stringMatching(/malformed/));
  });

  it("AL-2678 r2a (F5): answers the comments with Cache-Control: private, no-store, so no proxy or browser keeps a name a restriction has since withdrawn", async () => {
    const response = await GET(
      new NextRequest(`http://localhost/api/posts/${POST}/comments`),
      { params: Promise.resolve({ postId: POST }) },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
