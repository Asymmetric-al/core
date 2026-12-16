import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../fixtures/auth-memberships";

import type * as RequestSessionModule from "../../packages/api/src/shared/request-session-client";
import type * as AuthModule from "../../packages/auth/context";
import type { AuthContext } from "../../packages/auth/context";

const mocks = vi.hoisted(() => ({
  auth: null as AuthContext | null,
  rpc: vi.fn(),
  from: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: async () => mocks.auth,
}));

vi.mock(
  "../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<typeof RequestSessionModule>()),
    createRequestSessionClient: async () => ({
      rpc: mocks.rpc,
      from: mocks.from,
    }),
  }),
);

vi.mock("next/cache", () => ({
  revalidateTag: mocks.revalidateTag,
}));

function donorIn(tenantId: string): AuthContext {
  const memberships = membershipsForRole("donor", tenantId);
  const first = memberships[0];
  assert.isDefined(first);

  return {
    userId: "user-1",
    email: null,
    tenantId,
    role: "donor",
    memberships,
    assignment: {
      assignmentId: first.id,
      userId: "user-1",
      tenantId,
      revision: "1",
      membershipRole: "donor",
      staffRole: null,
      isTenantAdmin: false,
    },
    profileId: "profile-1",
    isAuthenticated: true,
  };
}

describe("reaction route handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockResolvedValue({ data: { applied: true }, error: null });
    mocks.from.mockImplementation((table: string) => {
      throw new Error(`Unexpected table read: ${table}`);
    });
  });

  it("refuses with 401 when no assignment resolved, before any RPC call", async () => {
    mocks.auth = {
      ...donorIn("tenant-1"),
      isAuthenticated: false,
      userId: null,
      tenantId: null,
      assignment: null,
    };
    const { POST } = await import("../../packages/api/src/posts/like");
    const postId = crypto.randomUUID();

    const res = await POST(
      new NextRequest(`http://localhost/api/posts/${postId}/like`, {
        method: "POST",
      }),
      { params: Promise.resolve({ postId }) },
    );

    expect(res.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("validates postId route params before any RPC call", async () => {
    mocks.auth = donorIn("tenant-1");
    const { POST } = await import("../../packages/api/src/posts/like");

    const res = await POST(
      new NextRequest("http://localhost/api/posts/not-a-uuid/like", {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
      }),
      { params: Promise.resolve({ postId: "not-a-uuid" }) },
    );

    expect(res.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("fails closed with 404 when react_to_ministry_update reports P0002", async () => {
    mocks.auth = donorIn("tenant-1");
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "P0002", message: "Post not found" },
    });
    const { POST } = await import("../../packages/api/src/posts/like");
    const postId = crypto.randomUUID();

    const res = await POST(
      new NextRequest(`http://localhost/api/posts/${postId}/like`, {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
      }),
      { params: Promise.resolve({ postId }) },
    );

    expect(res.status).toBe(404);
    expect(mocks.rpc).toHaveBeenCalledWith("react_to_ministry_update", {
      p_tenant_id: "tenant-1",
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
      mocks.auth = donorIn("tenant-2");
      mocks.rpc.mockResolvedValueOnce({ data, error: null });
      const { POST } = await import("../../packages/api/src/posts/like");
      const postId = crypto.randomUUID();

      const res = await POST(
        new NextRequest(`http://localhost/api/posts/${postId}/like`, {
          method: "POST",
          headers: { authorization: "Bearer test-token" },
        }),
        { params: Promise.resolve({ postId }) },
      );

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ success: true, applied });
      expect(mocks.revalidateTag).toHaveBeenCalledTimes(Number(applied));
    },
  );

  it("acts in the selected tenant for a person in two organizations, never reading profiles", async () => {
    mocks.auth = donorIn("tenant-2");
    const { POST } = await import("../../packages/api/src/posts/like");
    const postId = crypto.randomUUID();

    const res = await POST(
      new NextRequest(`http://localhost/api/posts/${postId}/like`, {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
      }),
      { params: Promise.resolve({ postId }) },
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true, applied: true });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith("react_to_ministry_update", {
      p_tenant_id: "tenant-2",
      p_post_id: postId,
      p_kind: "like",
    });
  });
});
