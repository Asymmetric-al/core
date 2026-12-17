import { SupabaseQuery } from "../../../../../packages/api/tests/fixtures/supabase-query";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, test, vi } from "vitest";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import { GET, POST } from "../../../../../packages/api/src/posts/index";
import { FEED_POST_SELECT } from "../../../../../packages/api/src/posts/select";
import type { Json } from "@asym/database/types";

const s = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  sessionRows: [] as Record<string, Json>[],
  authorRows: [] as Record<string, Json>[],
  sessionCalls: [] as [string, ...unknown[]][],
  adminCalls: [] as [string, ...unknown[]][],
  interactionClients: [] as unknown[],
  authorError: null as { message: string } | null,
}));

function recorder(
  calls: [string, ...unknown[]][],
  rows: () => Record<string, Json>[],
  error: () => { message: string } | null = () => null,
) {
  class FeedQuery extends SupabaseQuery<{
    data: Record<string, Json>[] | null;
    error: { message: string } | null;
  }> {
    private record(name: string, args: unknown[]) {
      calls.push([name, ...args]);

      return this;
    }
    select(...args: unknown[]) {
      return this.record("select", args);
    }
    eq(...args: unknown[]) {
      return this.record("eq", args);
    }
    or(...args: unknown[]) {
      return this.record("or", args);
    }
    in(...args: unknown[]) {
      return this.record("in", args);
    }
    order(...args: unknown[]) {
      return this.record("order", args);
    }
    range(...args: unknown[]) {
      return this.record("range", args);
    }
    async single() {
      return { data: rows()[0] ?? null, error: error() };
    }
    protected async result() {
      const failure = error();

      return failure
        ? { data: null, error: failure }
        : { data: rows(), error: null };
    }
  }

  const query = new FeedQuery();

  return {
    rpc(fn: string, args: unknown) {
      calls.push(["rpc", fn, args]);

      if (fn === "get_user_post_interactions") {
        s.interactionClients.push(this);

        return Promise.resolve({ data: [], error: null });
      }

      if (fn === "feed_post_authors") {
        const result = s.authorError
          ? { data: null, error: s.authorError }
          : { data: s.authorRows, error: null };

        return Promise.resolve(result);
      }

      const answer = { data: "post-new", error: null };

      return Object.assign(Promise.resolve(answer), {
        select: () => ({
          maybeSingle: async () => ({ data: { id: "worker-1" }, error: null }),
        }),
      });
    },
    from: (table: string) => {
      calls.push(["from", table]);

      return query;
    },
  };
}

const sessionClient = recorder(s.sessionCalls, () => s.sessionRows);

const adminClient = recorder(
  s.adminCalls,
  () => s.authorRows,
  () => s.authorError,
);

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: s.getAuthContext,
  requireAuth: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "feed-fixture");
});

afterAll(() => vi.unstubAllEnvs());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Feed reads must start no service-client queries. Record from() and rpc() even for unexecuted builders.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => adminClient,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Feed tests compare the exact caller client used for interactions and verify query-builder calls, including the absence of or().
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => sessionClient,
}));

function request(search: string) {
  return new NextRequest(`https://donor.example.test/api/posts${search}`, {
    headers: { authorization: "Bearer feed-fixture" },
  });
}

const signedIn = (role: "donor" | "missionary" | "staff") => ({
  userId: "user-1",
  profileId: "profile-1",
  tenantId: "tenant-1",
  assignmentId: "assignment-1",
  assignment: {
    assignmentId: "assignment-1",
    membershipRole: role,
    tenantId: "tenant-1",
    userId: "user-1",
  },
  role,
  isAuthenticated: true,
  memberships: membershipsForRole(role, "tenant-1"),
});

beforeEach(() => {
  s.sessionCalls.length = 0;
  s.adminCalls.length = 0;
  s.interactionClients.length = 0;
  s.sessionRows = [];
  s.authorRows = [];
  s.authorError = null;
  s.getAuthContext.mockResolvedValue(signedIn("donor"));
});

describe("GET /api/posts reads on the caller's own token (AL-2680, WP7 pull request 1, invariants 2, 5 and 11)", () => {
  it("selects the feed through the request's own client, so row security decides which updates come back, with no audience filter of its own", async () => {
    const response = await GET(request("?status=published&limit=5"));

    expect(response.status).toBe(200);
    expect(s.sessionCalls).toContainEqual(["from", "posts"]);
    expect(s.sessionCalls).toContainEqual(["select", FEED_POST_SELECT]);
    expect(s.sessionCalls).toContainEqual(["eq", "tenant_id", "tenant-1"]);
    expect(s.sessionCalls).toContainEqual(["eq", "status", "published"]);
    expect(s.sessionCalls.some(([name]) => name === "or")).toBe(false);
    expect(s.adminCalls).toEqual([]);
  });

  it("names the authors of the rows the caller read, and only those, through caller-token feed_post_authors with zero admin calls; a withheld worker's update carries no name or photo", async () => {
    s.sessionRows = [
      { id: "post-1", worker_withheld: false },
      { id: "post-2", worker_withheld: true },
    ];
    s.authorRows = [
      {
        post_id: "post-1",
        author_id: "profile-9",
        post_author_public_name: "Cedar",
        post_author_photo: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
      },
      {
        post_id: "post-2",
        author_id: "profile-8",
        post_author_public_name: "Hidden Name",
        post_author_photo: "https://img.test/b.png",
      },
    ];
    const response = await GET(request("?status=published"));

    const body: unknown = await response.json();

    expect(s.adminCalls).toEqual([]);
    expect(s.sessionCalls).toContainEqual([
      "rpc",
      "feed_post_authors",
      { p_post_ids: ["post-1", "post-2"] },
    ]);
    expect(body).toHaveProperty("posts", [
      expect.objectContaining({
        id: "post-1",
        post_author_public_name: "Cedar",
        author: {
          id: "profile-9",
          avatar_url: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
        },
      }),
      expect.objectContaining({
        id: "post-2",
        post_author_public_name: null,
        author: null,
      }),
    ]);
    expect(s.interactionClients).toEqual([sessionClient]);
  });

  it("reads one update by its id under the same organization, status and author checks, so a page can confirm what it saved (WP7 1b fix round, V1)", async () => {
    const id = "0b9c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";
    s.getAuthContext.mockResolvedValue(signedIn("missionary"));
    const response = await GET(request(`?status=draft&id=${id}&limit=1`));
    expect(response.status).toBe(200);
    expect(s.sessionCalls).toContainEqual(["eq", "id", id]);
    expect(s.sessionCalls).toContainEqual(["eq", "tenant_id", "tenant-1"]);
    expect(s.sessionCalls).toContainEqual(["eq", "status", "draft"]);
    expect(s.sessionCalls).toContainEqual(["eq", "author_user_id", "user-1"]);

    s.sessionCalls.length = 0;
    const refused = await GET(request("?status=draft&id=not-an-id"));
    expect(refused.status).toBe(400);
    expect(s.sessionCalls).toEqual([]);
  });

  it("reads a missionary's drafts as their own only, and refuses drafts to anyone else", async () => {
    s.getAuthContext.mockResolvedValue(signedIn("missionary"));
    await GET(request("?status=draft"));
    expect(s.sessionCalls).toContainEqual(["eq", "author_user_id", "user-1"]);

    s.getAuthContext.mockResolvedValue(signedIn("donor"));
    const refused = await GET(request("?status=draft"));
    expect(refused.status).toBe(403);
  });
});

describe("AL-2680 fix round S5: the feed names its columns, and a reviewer's reason and the author's login reach only the author here (a reviewer reads them in Mission Control)", () => {
  it("selects named columns only, none of them the reviewer's identity", () => {
    const columns = FEED_POST_SELECT.split(",").map((c) => c.trim());
    expect(columns).not.toContain("*");

    for (const hidden of ["reviewed_by", "reviewed_by_assignment_id"]) {
      expect(columns).not.toContain(hidden);
    }

    for (const shown of ["id", "content", "review_state", "worker_withheld"]) {
      expect(columns).toContain(shown);
    }
  });

  it("keeps the reason and the author's login on the caller's own update, and drops them from another person's update for every other reader, staff included", async () => {
    s.sessionRows = [
      {
        id: "post-1",
        author_user_id: "user-1",
        review_state: "rejected",
        review_reason: "Names a village",
        worker_withheld: false,
      },
      {
        id: "post-2",
        author_user_id: "user-2",
        review_state: "approved",
        review_reason: "automatic",
        worker_withheld: false,
      },
    ];
    s.getAuthContext.mockResolvedValue(signedIn("missionary"));

    const own: unknown = await (await GET(request("?status=published"))).json();

    expect(own).toHaveProperty(
      "posts.0",
      expect.objectContaining({
        author_user_id: "user-1",
        review_reason: "Names a village",
      }),
    );
    expect(own).not.toHaveProperty("posts.1.author_user_id");
    expect(own).toHaveProperty("posts.1.review_reason", null);

    s.getAuthContext.mockResolvedValue(signedIn("staff"));

    const staff: unknown = await (
      await GET(request("?status=published"))
    ).json();

    expect(staff).not.toHaveProperty("posts.1.author_user_id");
    expect(staff).toHaveProperty("posts.1.review_reason", null);
  });
});

describe("AL-2680 fix round A1: a submitted update is created once the command returned its id", () => {
  it("answers 201 with the update when naming its author fails, and logs the failure", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);
    s.getAuthContext.mockResolvedValue(signedIn("missionary"));
    s.sessionRows = [{ id: "post-new", worker_withheld: false }];
    s.authorError = { message: "author lookup detail" };

    const response = await POST(
      new NextRequest("https://missionary.example.test/api/posts", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer feed-fixture",
        },
        body: JSON.stringify({
          content: JSON.stringify({
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Hi" }] },
            ],
          }),
        }),
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      post: {
        id: "post-new",
        author: null,
        post_author_public_name: null,
      },
    });
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.anything());
    log.mockRestore();
  });
});

describe("AL-2678 r2a (F5): no proxy or browser keeps the feed, so a restriction shows at the next request", () => {
  it("answers an empty feed and a feed with posts with Cache-Control: private, no-store", async () => {
    const empty = await GET(request("?status=published"));
    expect(empty.status).toBe(200);
    expect(empty.headers.get("cache-control")).toBe("private, no-store");

    s.sessionRows = [{ id: "post-1", worker_withheld: false }];
    s.authorRows = [
      {
        post_id: "post-1",
        author_id: null,
        post_author_public_name: "Cedar",
        post_author_photo: null,
      },
    ];
    const full = await GET(request("?status=published"));
    expect(full.status).toBe(200);
    await expect(full.json()).resolves.toMatchObject({
      posts: [expect.any(Object)],
    });
    expect(full.headers.get("cache-control")).toBe("private, no-store");
  });
});

test("stores only supported legacy formatting and applies the same policy to rows on read", async () => {
  const content =
    '<p title="a<b<c" style="color:red">News <strong>today</strong><video></video></p>';

  const expected = "<p>News <strong>today</strong></p>";
  s.getAuthContext.mockResolvedValue(signedIn("missionary"));

  const response = await POST(
    new NextRequest("https://missionary.example.test/api/posts", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer feed-fixture",
      },
      body: JSON.stringify({ content }),
    }),
  );

  expect(response.status).toBe(201);
  expect(s.sessionCalls).toContainEqual([
    "rpc",
    "save_ministry_update",
    expect.objectContaining({ p_content: expected }),
  ]);

  s.sessionRows = [{ id: "post-1", content }];
  const feed = await GET(request("?status=published"));
  await expect(feed.json()).resolves.toHaveProperty("posts", [
    expect.objectContaining({ content: expected }),
  ]);
});
