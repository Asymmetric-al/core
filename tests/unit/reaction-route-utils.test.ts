import { nextWork } from "../../packages/api/tests/unit/next-request-store";
import {
  callerHeaders,
  offlineFetch,
  userId,
  tenantId as firstTenant,
  assignmentId as firstAssignment,
} from "../../packages/api/tests/unit/offline-supabase";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { IncrementalCache } from "next/dist/server/lib/incremental-cache";
import { NextRequest } from "next/server";
import { assert, describe, expect, it, vi } from "vitest";
import { POST as like } from "../../packages/api/src/posts/like";

const secondTenant = "00000000-0000-0000-0000-000000000002";
const secondAssignment = "00000000-0000-4000-8000-000000000153";

function donorIn(
  tenantId: string,
  answer: Response = Response.json({ applied: true }),
) {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  const rpc = vi.fn();
  const from = vi.fn();

  const assignmentId =
    tenantId === firstTenant ? firstAssignment : secondAssignment;

  const headers = {
    ...callerHeaders("donor"),
    "x-asym-name-tenant": tenantId,
    "x-asym-name-generation": "1",
    "x-asym-scope-generation": "1",
    "x-asym-tenant": tenantId,
    "x-asym-assignment": assignmentId,
  };

  const requests = offlineFetch(async (url, request) => {
    expect(request.headers.get("authorization")).toBe("Bearer offline-user");
    expect(request.headers.get("apikey")).toBe("test-anon-key");

    switch (url.pathname) {
      case "/auth/v1/user": {
        assert.equal(request.method, "GET");

        return Response.json({ id: userId });
      }

      case "/rest/v1/profiles": {
        assert.equal(request.method, "GET");
        assert.equal(request.headers.has("x-asym-assignment"), false);
        assert.equal(url.searchParams.get("select"), "id");
        assert.equal(url.searchParams.get("user_id"), `eq.${userId}`);

        return Response.json({ id: "profile-1" });
      }

      case "/rest/v1/rpc/current_user_assignments": {
        assert.equal(request.method, "POST");

        return Response.json(
          [
            { id: firstAssignment, tenant_id: firstTenant },
            { id: secondAssignment, tenant_id: secondTenant },
          ].map((row) => ({
            ...row,
            user_id: userId,
            role: "donor",
            staff_role: null,
            is_tenant_admin: false,
            updated_at: "2026-11-01T00:00:00Z",
          })),
        );
      }

      case "/rest/v1/rpc/react_to_ministry_update": {
        assert.equal(request.headers.get("x-asym-tenant"), tenantId);
        assert.equal(request.headers.get("x-asym-assignment"), assignmentId);
        assert.equal(request.method, "POST");
        rpc("react_to_ministry_update", await request.json());

        return answer;
      }

      default: {
        from(url.pathname);
        throw new Error("Unexpected reaction request");
      }
    }
  });

  const preview = {
    previewModeId: "unit",
    previewModeSigningKey: "unit",
    previewModeEncryptionKey: "unit",
  };

  const prerenderManifest = {
    version: 4,
    routes: {},
    dynamicRoutes: {},
    notFoundRoutes: [],
    preview,
  } as const;

  const work = {
    ...nextWork("/api/posts/[postId]/like/route"),
    incrementalCache: new IncrementalCache({
      dev: false,
      requestHeaders: {},
      previewProps: preview,
      prerenderManifest,
    }),
    pendingRevalidatedTags: [],
  };

  const POST = (request: NextRequest, context: Parameters<typeof like>[1]) =>
    workAsyncStorage.run(work, () => like(request, context));

  return {
    rpc,
    from,
    requests,
    headers,
    POST,
    tags: work.pendingRevalidatedTags,
    revalidations: vi.spyOn(work.pendingRevalidatedTags, "findIndex"),
  };
}

describe("reaction route handlers", () => {
  it("refuses with 401 when no assignment resolved, before any RPC call", async () => {
    const rpc = vi.fn(() => {
      throw new Error("Unexpected request without a session");
    });

    offlineFetch(rpc);
    const postId = crypto.randomUUID();

    const res = await like(
      new NextRequest(`http://localhost/api/posts/${postId}/like`, {
        method: "POST",
      }),
      { params: Promise.resolve({ postId }) },
    );

    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("validates postId route params before any RPC call", async () => {
    const { POST, headers, rpc } = donorIn(firstTenant);

    const res = await POST(
      new NextRequest("http://localhost/api/posts/not-a-uuid/like", {
        method: "POST",
        headers,
      }),
      { params: Promise.resolve({ postId: "not-a-uuid" }) },
    );

    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("fails closed with 404 when react_to_ministry_update reports P0002", async () => {
    const { POST, headers, rpc } = donorIn(
      firstTenant,
      Response.json(
        { code: "P0002", message: "Post not found" },
        { status: 404 },
      ),
    );

    const postId = crypto.randomUUID();

    const res = await POST(
      new NextRequest(`http://localhost/api/posts/${postId}/like`, {
        method: "POST",
        headers,
      }),
      { params: Promise.resolve({ postId }) },
    );

    expect(res.status).toBe(404);
    expect(rpc).toHaveBeenCalledWith("react_to_ministry_update", {
      p_tenant_id: firstTenant,
      p_post_id: postId,
      p_kind: "like",
    });
  });

  it.each([
    { data: [{ applied: true }], applied: true },
    { data: [{ applied: false }, { applied: true }], applied: false },
    { data: [[{ applied: true }]], applied: false },
    { data: { applied: "true" }, applied: false },
    { data: [null, { applied: true }], applied: false },
    { data: null, applied: false },
  ])(
    "only revalidates for a confirmed first reaction result $data",
    async ({ data, applied }) => {
      const { POST, headers, tags, revalidations } = donorIn(
        secondTenant,
        Response.json(data),
      );

      const postId = crypto.randomUUID();

      const res = await POST(
        new NextRequest(`http://localhost/api/posts/${postId}/like`, {
          method: "POST",
          headers,
        }),
        { params: Promise.resolve({ postId }) },
      );

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ success: true, applied });
      expect(revalidations).toHaveBeenCalledTimes(Number(applied));
      expect(tags).toHaveLength(Number(applied));
      expect(tags).toMatchObject(
        applied ? [{ tag: `post:${postId}`, profile: "max" }] : [],
      );
    },
  );

  it("acts in the selected tenant for a person in two organizations, never reading profiles", async () => {
    const { POST, headers, rpc, from, requests } = donorIn(secondTenant);
    const postId = crypto.randomUUID();

    const res = await POST(
      new NextRequest(`http://localhost/api/posts/${postId}/like`, {
        method: "POST",
        headers,
      }),
      { params: Promise.resolve({ postId }) },
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true, applied: true });
    expect(from).not.toHaveBeenCalled();
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/auth/v1/user",
      "/rest/v1/profiles",
      "/rest/v1/rpc/current_user_assignments",
      "/rest/v1/rpc/react_to_ministry_update",
    ]);
    expect(rpc).toHaveBeenCalledWith("react_to_ministry_update", {
      p_tenant_id: secondTenant,
      p_post_id: postId,
      p_kind: "like",
    });
  });
});
