import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PATCH } from "../../../../../packages/api/src/posts/post";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import type * as SessionModule from "../../../../../packages/api/src/shared/request-session-client";
import type * as AuthModule from "../../../../../packages/auth/context";

const s = vi.hoisted(() => ({
  auth: null as unknown,
  rpc: vi.fn(),
  reads: [] as Array<[string, ...unknown[]]>,
  row: null as Record<string, unknown> | null,
  serviceKeyUsed: vi.fn(),
}));

vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: async () => s.auth,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    s.serviceKeyUsed();
    throw new Error("service-key client used");
  },
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original<typeof SessionModule>()),
    createRequestSessionClient: async () => ({
      rpc: s.rpc,
      from: (table: string) => {
        s.reads.push(["from", table]);

        const query = {
          select: (columns: string) => {
            s.reads.push(["select", columns]);

            return query;
          },
          eq: (column: string, value: unknown) => {
            s.reads.push(["eq", column, value]);

            return query;
          },
          maybeSingle: async () => ({ data: s.row, error: null }),
          single: async () => ({ data: s.row, error: null }),
        };

        return query;
      },
    }),
  }),
);

vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

const TENANT = "tenant-1";
const version = "2026-11-11T12:00:00.000Z";
const postId = "11111111-2222-4333-8444-555555555555";

const body = {
  title: "Clinic opens",
  content: "<p>New draft text</p>",
  post_type: "Update",
  visibility: "public",
  status: "draft",
  media: [],
};

const request = (payload: Record<string, unknown>) =>
  new NextRequest(`http://localhost/api/posts/${postId}`, {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer patch-fixture",
    },
    body: JSON.stringify(payload),
  });

const params = { params: Promise.resolve({ postId }) };

beforeEach(() => {
  s.rpc.mockReset();
  s.reads.length = 0;
  s.serviceKeyUsed.mockReset();
  s.row = {
    image_url: "https://example.org/cover.jpg",
    media: [{ type: "image", url: "https://example.org/old.jpg" }],
    id: postId,
    updated_at: "2026-11-11T12:00:01.000Z",
  };
  s.auth = {
    userId: "user-1",
    profileId: "profile-1",
    tenantId: TENANT,
    role: "missionary",
    isAuthenticated: true,
    memberships: membershipsForRole("missionary", TENANT),
    assignment: {
      assignmentId: "assignment-1",
      userId: "user-1",
      tenantId: TENANT,
      membershipRole: "missionary",
      staffRole: null,
      isTenantAdmin: false,
      revision: "1",
    },
    assignmentDenial: null,
  };
});

describe("PATCH /api/posts/[postId]: an edit goes through the own-ministry lane on the missionary's own token (AL-2680 fix round C1)", () => {
  it("passes every field and the autosave's preconditions to save_ministry_update, reads the update back on the same token, and never opens the service key", async () => {
    s.rpc.mockResolvedValue({
      data: { id: postId, revision: "2026-11-11T12:00:01.000Z" },
      error: null,
    });

    const response = await PATCH(
      request({ ...body, autosave: true, expected_updated_at: version }),
      params,
    );

    expect(response.status).toBe(200);
    expect(s.rpc).toHaveBeenCalledWith("save_ministry_update", {
      p_tenant_id: TENANT,
      p_post_id: postId,
      p_title: "Clinic opens",
      p_content: "<p>New draft text</p>",
      p_media: [],
      p_visibility: "public",
      p_post_type: "Update",
      p_publish: false,
      p_expected_updated_at: version,
      p_expected_draft: true,
    });
    expect(s.reads).toContainEqual(["from", "posts"]);
    expect(s.reads).toContainEqual(["eq", "id", postId]);
    expect(s.serviceKeyUsed).not.toHaveBeenCalled();
    expect((await response.json()).post).toMatchObject({
      id: postId,
      image_url: null,
      media: [],
    });
  });

  it("WP7 1e (issue 2850 item 28): answers the revision its own save stored, whatever the read-back shows: the row, a row another tab has written since, or nothing", async () => {
    const own = "2026-11-11T12:00:01.000Z";
    s.rpc.mockResolvedValue({
      data: { id: postId, revision: own },
      error: null,
    });

    for (const [label, row] of [
      ["the row as saved", { id: postId, updated_at: own }],
      ["a later write", { id: postId, updated_at: "2026-11-11T12:00:09.000Z" }],
      ["no row", null],
    ] as const) {
      s.row = row as Record<string, unknown> | null;

      const log = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      const response = await PATCH(
        request({ ...body, expected_updated_at: version }),
        params,
      );

      log.mockRestore();
      expect(response.status, label).toBe(200);

      const answer = (await response.json()) as {
        post: { id: string };
        revision: string;
      };

      expect(answer.revision, label).toBe(own);
      expect(answer.post.id, label).toBe(postId);
    }
  });

  it("WP7 1e: a command that committed but named no revision is still a save that went through: 200 with no revision, never a read-back's updated_at in its place", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    s.rpc.mockResolvedValue({ data: postId, error: null });

    const response = await PATCH(
      request({ ...body, expected_updated_at: version }),
      params,
    );

    log.mockRestore();
    expect(response.status).toBe(200);
    const answer = (await response.json()) as Record<string, unknown>;
    expect(answer).not.toHaveProperty("revision");
    expect(answer.post).toEqual({ id: postId });
  });

  it("publishes an edit with no autosave precondition", async () => {
    s.rpc.mockResolvedValue({
      data: { id: postId, revision: "2026-11-11T12:00:01.000Z" },
      error: null,
    });

    const response = await PATCH(
      request({ ...body, status: "published", expected_updated_at: null }),
      params,
    );

    expect(response.status).toBe(200);
    expect(s.rpc).toHaveBeenCalledWith(
      "save_ministry_update",
      expect.objectContaining({
        p_publish: true,
        p_expected_updated_at: null,
        p_expected_draft: false,
      }),
    );
  });

  it("answers 409 for a stale write, 404 for an update that is not the caller's own, and the workspace's one 409 WORKER_RECORD_NOT_SET_UP when the lane cannot place the caller (D-18, AL-2678 WP5 rest part C)", async () => {
    s.rpc.mockResolvedValue({
      data: null,
      error: { code: "40001", message: "Post changed since it was loaded" },
    });
    expect((await PATCH(request(body), params)).status).toBe(409);

    s.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message: "tenant_guard: the update is not the caller's own",
      },
    });
    const notOwn = await PATCH(request(body), params);
    expect(notOwn.status).toBe(404);

    s.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message:
          "tenant_guard: the caller's worker record is not linked to their sign-in",
        hint: "worker_not_linked",
      },
    });
    const unlinked = await PATCH(request(body), params);
    expect(unlinked.status).toBe(409);
    await expect(unlinked.json()).resolves.toMatchObject({
      error:
        "Your sign-in isn’t connected to a worker record in this organization yet. An administrator here can connect it by inviting you to your record.",
      code: "WORKER_RECORD_NOT_SET_UP",
    });
  });

  it("answers a fixed sentence, never the database's words, when the command fails otherwise", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    s.rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "relation detail from the database" },
    });
    const failed = await PATCH(request(body), params);
    expect(failed.status).toBe(500);
    expect(((await failed.json()) as { error: string }).error).toBe(
      "Couldn’t save that update. Nothing was changed.",
    );
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("refuses an edit that leaves its title out, before any command, and an empty or null title still clears it (AL-2680, round 3, R2)", async () => {
    const refused = await PATCH(request({ ...body, title: undefined }), params);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe(
      "Send the update’s title, words, visibility and status.",
    );
    expect(s.rpc).not.toHaveBeenCalled();

    s.rpc.mockResolvedValue({
      data: { id: postId, revision: "2026-11-11T12:00:01.000Z" },
      error: null,
    });

    for (const title of ["", "   ", null]) {
      s.rpc.mockClear();
      const cleared = await PATCH(request({ ...body, title }), params);
      expect(cleared.status, JSON.stringify(title)).toBe(200);
      expect(s.rpc).toHaveBeenCalledWith(
        "save_ministry_update",
        expect.objectContaining({ p_title: null }),
      );
    }
  });

  it("refuses an edit without its words, visibility or status, and an autosave without its revision or as a published update, before any command", async () => {
    for (const payload of [
      { ...body, title: undefined },
      { ...body, content: undefined },
      { ...body, visibility: undefined },
      { ...body, status: undefined },
      { ...body, autosave: true },
      {
        ...body,
        autosave: true,
        status: "published",
        expected_updated_at: version,
      },
    ]) {
      const response = await PATCH(request(payload), params);
      expect(response.status, JSON.stringify(payload)).toBe(400);
    }

    expect(s.rpc).not.toHaveBeenCalled();
  });
});
