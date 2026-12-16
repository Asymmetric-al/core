import { SupabaseQuery } from "../../../../packages/api/tests/fixtures/supabase-query";
import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { GET as comments } from "../../../../packages/api/src/admin/comments/index";
import {
  GET as posts,
  POST as createAdminPost,
} from "../../../../packages/api/src/admin/posts/index";
import { GET as onePost } from "../../../../packages/api/src/admin/posts/post";
import { GET as feed } from "../../../../packages/api/src/posts/index";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  auth: vi.fn(),
  role: vi.fn(),
  session: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: mocks.admin,
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: mocks.auth,
  requireRole: mocks.role,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: mocks.role,
  requireTenantAdministrator: mocks.role,
  requireRoleClass: mocks.role,
  requireAuth: () => undefined,
  requestScopeOf: () => ({
    tenantId: "tenant-a",
    assignmentId: "assignment-a",
  }),
}));

vi.mock("../../../../packages/api/src/shared/request-session-client", () => ({
  createRequestSessionClient: mocks.session,
  requestCarriesSupabaseSession: () => true,
}));

function query(result: {
  data?: unknown[] | null;
  error: { message: string } | null;
  count?: number | null;
}) {
  const settled = Promise.resolve(result);

  class ModerationQuery extends SupabaseQuery<typeof result> {
    select = vi.fn<(columns: string) => PromiseLike<typeof result>>();
    eq = vi.fn();
    in = vi.fn();
    order = vi.fn();
    range = vi.fn();

    protected result() {
      return settled;
    }
  }

  const q = new ModerationQuery();

  for (const fn of [q.select, q.eq, q.in, q.order, q.range]) {
    fn.mockReturnValue(q);
  }

  return q;
}

beforeEach(() => {
  mocks.auth.mockResolvedValue({ tenantId: "tenant-a", role: "admin" });
});

interface AuthorRow {
  user_id: string;
  profile_id: string;
  first_name: string;
  last_name: string;
  full_name: string | null;
  avatar_url: string | null;
}

const authorsOf = (...rows: AuthorRow[]) =>
  vi.fn(async () => ({ data: rows, error: null }));

test.each([
  ["/api/posts", feed],
  ["/api/admin/posts", posts],
] as const)(
  "%s ignores a login filter and still limits posts to this organization",
  async (path, read) => {
    const first = {
      tenant_id: "tenant-a",
      status: "published",
      id: "first",
      missionary_id: "login-1",
      ministry_assignment_id: "worker-1",
      created_at: "2026-01-02",
    };

    mocks.session.mockResolvedValue({
      ...strictTableClient({
        posts: [
          first,
          {
            ...first,
            id: "second",
            missionary_id: "login-2",
            ministry_assignment_id: "worker-2",
            created_at: "2026-01-01",
          },
          { ...first, id: "outside", tenant_id: "tenant-b" },
        ],
      }),
      rpc: authorsOf(),
    });

    const list = async (search: string) => {
      const response = await read(
        new NextRequest(`https://core.test${path}${search}`),
      );

      expect(response.status).toBe(200);

      return z
        .object({ posts: z.array(z.unknown()) })
        .parse(await response.json()).posts;
    };

    const all = await list("");
    expect(all).toMatchObject([
      { id: "first", ministry_assignment_id: "worker-1" },
      { id: "second", ministry_assignment_id: "worker-2" },
    ]);
    await expect(list("?missionaryId=login-1")).resolves.toEqual(all);

    if (read !== feed) {
      return;
    }

    expect(all[0]).not.toHaveProperty("missionary_id");
  },
);

test("looks up comment authors by login within the authenticated tenant (D-18: AL-2677 WP4b Wave 3: authors come from admin_comment_authors on the reviewer's session)", async () => {
  const rows = query({
    data: [
      {
        id: "comment",
        user_id: "person",
        content: "Hello",
        created_at: "2026-01-01",
        post: {
          id: "update",
          tenant_id: "tenant-a",
          content: "News",
          ministry_assignment_id: "worker-1",
        },
      },
    ],
    error: null,
    count: 1,
  });

  const rpc = authorsOf({
    user_id: "person",
    profile_id: "person-profile",
    first_name: "Ada",
    last_name: "Lee",
    full_name: null,
    avatar_url: null,
  });

  mocks.session.mockResolvedValue({ from: vi.fn(() => rows), rpc });

  const response = await comments(
    new NextRequest("https://core.test/api/admin/comments?limit=20"),
  );

  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("admin_comment_authors", {
    p_user_ids: ["person"],
  });
  expect(rows.eq).toHaveBeenCalledWith("post.tenant_id", "tenant-a");
  const select = z.string().parse(rows.select.mock.calls[0]?.[0]);
  expect(select).not.toContain("profiles!user_id");
  expect(select).not.toContain("missionary_id");
  expect(/!inner\(([^)]+)\)/.exec(select)?.[1]?.split(/,\s*/)).toEqual(
    expect.arrayContaining([
      "id",
      "content",
      "ministry_assignment_id",
      "tenant_id",
    ]),
  );

  const body: unknown = await response.json();
  expect(body).toMatchObject({
    total: 1,
    comments: [
      {
        id: "comment",
        content: "Hello",
        created_at: "2026-01-01",
        post: { content: "News" },
        author: {
          id: "person-profile",
          first_name: "Ada",
          last_name: "Lee",
          full_name: "Ada Lee",
          avatar_url: null,
        },
      },
    ],
  });
});

test("reports author lookup errors with a sanitized message (AL-2671) (D-18: AL-2677 WP4b Wave 3: authors come from admin_comment_authors on the reviewer's session)", async () => {
  const rows = query({
    data: [{ id: "comment", user_id: "person" }],
    error: null,
  });

  mocks.session.mockResolvedValue({
    from: () => rows,
    rpc: vi.fn(async () => ({
      data: null,
      error: { message: "Profile lookup failed" },
    })),
  });

  const response = await comments(
    new NextRequest("https://core.test/api/admin/comments"),
  );

  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toHaveProperty(
    "error",
    "Failed to load comment authors.",
  );
});

test("keeps a missing tenant author anonymous (D-18: AL-2677 WP4b Wave 3: authors come from admin_comment_authors on the reviewer's session)", async () => {
  const rows = query({
    data: [{ id: "comment", user_id: "outside" }],
    error: null,
  });

  mocks.session.mockResolvedValue({ from: () => rows, rpc: authorsOf() });

  const response = await comments(
    new NextRequest("https://core.test/api/admin/comments"),
  );

  await expect(response.json()).resolves.toHaveProperty(
    "comments.0.author",
    null,
  );
});

test("supports a multi-status review queue and returns its exact filtered count, read on the reviewer's own token", async () => {
  const q = query({
    data: [
      {
        id: "old-flagged",
        image_url: "https://example.org/x.jpg",
        media: [{ type: "image", url: "https://example.org/x.jpg" }],
        content: 'News<img src="https://example.org/x.jpg">',
      },
    ],
    error: null,
    count: 7,
  });

  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  mocks.session.mockResolvedValue({ from: () => q, rpc });
  mocks.admin.mockImplementation(() => {
    throw new Error("getAdminClient must not be called by admin posts");
  });

  const response = await posts(
    new NextRequest(
      "https://core.test/api/admin/posts?status=flagged,hidden,pending_review&limit=100",
    ),
  );

  expect(response.status).toBe(200);
  expect(q.in).toHaveBeenCalledWith("status", [
    "flagged",
    "hidden",
    "pending_review",
  ]);
  expect(q.eq).toHaveBeenCalledWith("tenant_id", "tenant-a");
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    total: 7,
    posts: [
      {
        image_url: null,
        media: [],
        content: "News",
      },
    ],
  });
});

test("filters by review state and counts the updates waiting for review (AL-2680, WP7 pull request 1)", async () => {
  const q = query({ data: [], error: null, count: 3 });
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  mocks.session.mockResolvedValue({ from: () => q, rpc });
  mocks.admin.mockImplementation(() => {
    throw new Error("getAdminClient must not be called by admin posts");
  });

  const response = await posts(
    new NextRequest(
      "https://core.test/api/admin/posts?reviewState=submitted&status=published",
    ),
  );

  expect(response.status).toBe(200);
  expect(q.eq).toHaveBeenCalledWith("review_state", "submitted");
  expect(q.eq).toHaveBeenCalledWith("status", "published");
  await expect(response.json()).resolves.toHaveProperty("stats.waiting", 3);
});

test("reads updates and author public names/photos on the reviewer's own token via staff_post_authors without calling getAdminClient, showing restricted aliases", async () => {
  const rows = query({
    data: [
      { id: "post-1", missionary_id: "profile-1" },
      { id: "post-2", missionary_id: "profile-2" },
    ],
    error: null,
    count: 2,
  });

  const rpc = vi.fn().mockResolvedValue({
    data: [
      {
        post_id: "post-1",
        author_public_name: "Grace Approved",
        author_photo: "/api/media/00000000-0000-4000-8000-000000000010",
      },
      {
        post_id: "post-2",
        author_public_name: "Alias Cedar",
        author_photo: null,
      },
    ],
    error: null,
  });

  mocks.session.mockResolvedValue({ from: () => rows, rpc });
  mocks.admin.mockImplementation(() => {
    throw new Error("getAdminClient must not be called by admin posts");
  });

  const response = await posts(
    new NextRequest("https://core.test/api/admin/posts"),
  );

  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("staff_post_authors", {
    p_post_ids: ["post-1", "post-2"],
  });
  const json: unknown = await response.json();
  expect(json).toHaveProperty("posts.0.author", {
    full_name: "Grace Approved",
    first_name: null,
    last_name: null,
    avatar_url: "/api/media/00000000-0000-4000-8000-000000000010",
  });
  expect(json).toHaveProperty("posts.1.author", {
    full_name: "Alias Cedar",
    first_name: null,
    last_name: null,
    avatar_url: null,
  });
});

test("fails the read with a sanitized message when a count fails rather than claiming zero (AL-2671)", async () => {
  const rows = query({ data: [], error: null, count: 0 });

  const failed = query({
    count: null,
    error: { message: "Count unavailable" },
  });

  const from = vi.fn().mockReturnValueOnce(rows).mockReturnValue(failed);
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  mocks.session.mockResolvedValue({ from, rpc });
  mocks.admin.mockImplementation(() => {
    throw new Error("getAdminClient must not be called by admin posts");
  });

  const response = await posts(
    new NextRequest("https://core.test/api/admin/posts"),
  );

  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toHaveProperty(
    "error",
    "Post counts unavailable",
  );
});

test("T5 partners.24 (AL-2680): Mission Control writes no update of its own: its POST answers 403 and opens no client", async () => {
  mocks.admin.mockReset();
  mocks.session.mockReset();

  const response = await createAdminPost(
    new NextRequest("https://core.test/api/admin/posts", {
      method: "POST",
      body: JSON.stringify({ content: "x" }),
    }),
  );

  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toEqual({ error: "Read-only demo" });
  expect(mocks.admin).not.toHaveBeenCalled();
  expect(mocks.session).not.toHaveBeenCalled();
});

test("T5 races.11 (AL-2680): the single-update read takes the row on the reviewer's own token and names its author via staff_post_authors with zero getAdminClient calls", async () => {
  const order: string[] = [];

  const row = Object.assign(query({ data: null, error: null }), {
    single: vi.fn(async () => {
      order.push("token read");

      return {
        data: {
          id: "post-1",
          missionary_id: "profile-1",
          media: [{ type: "image", url: "https://example.org/a.jpg" }],
          image_url: "https://example.org/a.jpg",
          content: 'News<img src="https://example.org/a.jpg">',
        },
        error: null,
      };
    }),
  });

  const rpc = vi.fn(async (fn: string, args: unknown) => {
    order.push(`session rpc ${fn} ${JSON.stringify(args)}`);

    return {
      data: [
        {
          post_id: "post-1",
          author_public_name: "Alias Cedar",
          author_photo: null,
        },
      ],
      error: null,
    };
  });

  mocks.session.mockResolvedValue({ from: () => row, rpc });
  mocks.admin.mockImplementation(() => {
    throw new Error("getAdminClient must not be called by admin posts");
  });

  const response = await onePost(
    new NextRequest("https://core.test/api/admin/posts/post-1"),
    { params: Promise.resolve({ postId: "post-1" }) },
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    post: {
      media: [],
      image_url: null,
      content: "News",
      author: {
        full_name: "Alias Cedar",
        first_name: null,
        last_name: null,
        avatar_url: null,
      },
    },
  });
  expect(order).toEqual([
    "token read",
    'session rpc staff_post_authors {"p_post_ids":["post-1"]}',
  ]);
  expect(row.eq).toHaveBeenCalledWith("id", "post-1");
  expect(row.eq).toHaveBeenCalledWith("tenant_id", "tenant-a");
});
