import type { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

import { memberPages, memberRow } from "../../../fixtures/fake-service-client";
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
import {
  GET as posts,
  POST as createAdminPost,
} from "../../../../packages/api/src/admin/posts/index";
import { GET as onePost } from "../../../../packages/api/src/admin/posts/post";
import { GET as comments } from "../../../../packages/api/src/admin/comments/index";
import { TENANT_MEMBER_PAGE_SIZE } from "../../../../packages/api/src/shared/tenant-members";
function query(result: object) {
  const q = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    range: vi.fn(),
    then: Promise.resolve(result).then.bind(Promise.resolve(result)),
  };
  for (const fn of [q.select, q.eq, q.in, q.order, q.range])
    fn.mockReturnValue(q);
  return q;
}
beforeEach(() => {
  mocks.auth.mockResolvedValue({ tenantId: "tenant-a", role: "admin" });
});
/**
 * AL-2675 (WP2a sweep; NR-68): a comment's author is found through their
 * login's membership in the tenant (`tenant_member_profiles`); profiles are
 * then read by id alone, never filtered on the profile's tenant column.
 */
const membersOf = (...people: string[]) =>
  vi.fn(memberPages(people.map((p) => memberRow({ profileId: p, userId: p }))));
it("looks up comment authors by profile id within the authenticated tenant", async () => {
  const rows = query({
    data: [
      {
        id: "comment",
        user_id: "person",
        content: "Hello",
        post: { tenant_id: "tenant-a" },
      },
    ],
    error: null,
    count: 1,
  });
  const profiles = query({
    data: [
      { id: "person", first_name: "Ada", last_name: "Lee", avatar_url: null },
    ],
    error: null,
  });
  const from = vi.fn((table: string) =>
    table === "profiles" ? profiles : rows,
  );
  const rpc = membersOf("person");
  mocks.admin.mockReturnValue({ client: { from, rpc } });
  const response = await comments(
    new Request("https://core.test/api/admin/comments?limit=20") as NextRequest,
  );
  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("tenant_member_profiles", {
    p_tenant_id: "tenant-a",
    p_profile_ids: null,
    p_user_ids: ["person"],
    p_include_revoked: true,
    p_role: null,
    p_tenant_admin: null,
    p_after_membership_id: null,
    p_limit: TENANT_MEMBER_PAGE_SIZE,
  });
  expect(profiles.eq).not.toHaveBeenCalled();
  expect(profiles.in).toHaveBeenCalledWith("id", ["person"]);
  expect(rows.eq).toHaveBeenCalledWith("post.tenant_id", "tenant-a");
  expect(rows.select.mock.calls[0][0]).not.toContain("profiles!user_id");
  expect((await response.json()).comments[0].author).toMatchObject({
    first_name: "Ada",
    last_name: "Lee",
    full_name: "Ada Lee",
    avatar_url: null,
  });
});
it("reports author lookup errors explicitly", async () => {
  const rows = query({
    data: [{ id: "comment", user_id: "person" }],
    error: null,
  });
  const profiles = query({
    data: null,
    error: { message: "Profile lookup failed" },
  });
  mocks.admin.mockReturnValue({
    client: {
      from: (table: string) => (table === "profiles" ? profiles : rows),
      rpc: membersOf("person"),
    },
  });
  const response = await comments(
    new Request("https://core.test/api/admin/comments") as NextRequest,
  );
  expect(response.status).toBe(500);
  expect((await response.json()).error).toBe("Profile lookup failed");
});
it("keeps a missing tenant author anonymous", async () => {
  const rows = query({
    data: [{ id: "comment", user_id: "outside" }],
    error: null,
  });
  const profiles = query({ data: [], error: null });
  // No membership in this tenant: the author stays anonymous and no profile
  // is read at all.
  mocks.admin.mockReturnValue({
    client: {
      from: (table: string) => (table === "profiles" ? profiles : rows),
      rpc: membersOf(),
    },
  });
  const response = await comments(
    new Request("https://core.test/api/admin/comments") as NextRequest,
  );
  expect((await response.json()).comments[0].author).toBeNull();
});
it("supports a multi-status review queue and returns its exact filtered count, read on the reviewer's own token", async () => {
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
    new Request(
      "https://core.test/api/admin/posts?status=flagged,hidden,pending_review&limit=100",
    ) as NextRequest,
  );
  expect(response.status).toBe(200);
  expect(q.in).toHaveBeenCalledWith("status", [
    "flagged",
    "hidden",
    "pending_review",
  ]);
  expect(q.eq).toHaveBeenCalledWith("tenant_id", "tenant-a");
  const body = await response.json();
  expect(body.total).toBe(7);
  expect(body.posts[0]).toMatchObject({
    image_url: null,
    media: [],
    content: "News",
  });
});
it("filters by review state and counts the updates waiting for review (AL-2680, WP7 pull request 1)", async () => {
  const q = query({ data: [], error: null, count: 3 });
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  mocks.session.mockResolvedValue({ from: () => q, rpc });
  mocks.admin.mockImplementation(() => {
    throw new Error("getAdminClient must not be called by admin posts");
  });
  const response = await posts(
    new Request(
      "https://core.test/api/admin/posts?reviewState=submitted&status=published",
    ) as NextRequest,
  );
  expect(response.status).toBe(200);
  expect(q.eq).toHaveBeenCalledWith("review_state", "submitted");
  expect(q.eq).toHaveBeenCalledWith("status", "published");
  expect((await response.json()).stats.waiting).toBe(3);
});
it("reads updates and author public names/photos on the reviewer's own token via staff_post_authors without calling getAdminClient, showing restricted aliases", async () => {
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
    new Request("https://core.test/api/admin/posts") as NextRequest,
  );
  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("staff_post_authors", {
    p_post_ids: ["post-1", "post-2"],
  });
  const json = await response.json();
  expect(json.posts[0].author).toEqual({
    full_name: "Grace Approved",
    first_name: null,
    last_name: null,
    avatar_url: "/api/media/00000000-0000-4000-8000-000000000010",
  });
  expect(json.posts[1].author).toEqual({
    full_name: "Alias Cedar",
    first_name: null,
    last_name: null,
    avatar_url: null,
  });
});
it("fails the read when a count fails rather than claiming zero", async () => {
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
    new Request("https://core.test/api/admin/posts") as NextRequest,
  );
  expect(response.status).toBe(500);
  expect((await response.json()).error).toBe("Count unavailable");
});
it("T5 partners.24 (AL-2680): Mission Control writes no update of its own: its POST answers 403 and opens no client", async () => {
  mocks.admin.mockReset();
  mocks.session.mockReset();
  const response = await createAdminPost(
    new Request("https://core.test/api/admin/posts", {
      method: "POST",
      body: JSON.stringify({ content: "x" }),
    }) as NextRequest,
  );
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "Read-only demo" });
  expect(mocks.admin).not.toHaveBeenCalled();
  expect(mocks.session).not.toHaveBeenCalled();
});
it("T5 races.11 (AL-2680): the single-update read takes the row on the reviewer's own token and names its author via staff_post_authors with zero getAdminClient calls", async () => {
  const order: string[] = [];
  const row = query({ data: null, error: null });
  Object.assign(row, {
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
    new Request("https://core.test/api/admin/posts/post-1") as NextRequest,
    { params: Promise.resolve({ postId: "post-1" }) },
  );
  expect(response.status).toBe(200);
  expect((await response.json()).post).toMatchObject({
    media: [],
    image_url: null,
    content: "News",
    author: {
      full_name: "Alias Cedar",
      first_name: null,
      last_name: null,
      avatar_url: null,
    },
  });
  expect(order).toEqual([
    "token read",
    'session rpc staff_post_authors {"p_post_ids":["post-1"]}',
  ]);
  expect(row.eq).toHaveBeenCalledWith("id", "post-1");
  expect(row.eq).toHaveBeenCalledWith("tenant_id", "tenant-a");
});
