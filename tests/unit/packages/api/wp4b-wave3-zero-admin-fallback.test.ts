import { SupabaseQuery } from "../../../../packages/api/tests/fixtures/supabase-query";
import { z } from "zod";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../../../fixtures/auth-memberships";

import type * as AuthModule from "@asym/auth/context";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const ASSIGNMENT_ID = "33333333-3333-4333-8333-333333333333";
const COMMENT_ID = "44444444-4444-4444-8444-444444444444";
const POST_ID = "55555555-5555-4555-8555-555555555555";
const LOCATION_ID = "66666666-6666-4666-8666-666666666666";
const PROFILE_ID = "77777777-7777-4777-8777-777777777777";

const AUTH_HEADERS = { authorization: "Bearer test-token" };

const JSON_AUTH_HEADERS = {
  authorization: "Bearer test-token",
  "content-type": "application/json",
};

const mocks = vi.hoisted(() => ({
  getAdminClient: vi.fn(() => {
    throw new Error("FORBIDDEN_ADMIN_CLIENT_CALL");
  }),
  createAdminClient: vi.fn(() => {
    throw new Error("FORBIDDEN_ADMIN_CLIENT_CALL");
  }),
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  sessionFrom: vi.fn(),
  sessionRpc: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: mocks.getAdminClient,
  createAdminClient: mocks.createAdminClient,
  publicAdminClientFailure: () => "Admin unavailable",
}));

vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: mocks.getAuthContext,
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (orig) => ({
    ...(await orig<
      typeof import("../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: mocks.createRequestSessionClient,
  }),
);

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}));

type Role = "admin" | "staff" | "donor";

function makeAuth(role: Role) {
  const memberships = membershipsForRole(role, TENANT_ID);

  return {
    isAuthenticated: true,
    userId: USER_ID,
    profileId: USER_ID,
    tenantId: TENANT_ID,
    email: `${role}@w3.test`,
    role,
    memberships,
    assignment: {
      assignmentId: ASSIGNMENT_ID,
      userId: USER_ID,
      tenantId: TENANT_ID,
      membershipRole: role === "donor" ? "donor" : "staff",
      staffRole: role === "donor" ? null : "development",
      isTenantAdmin: role === "admin",
      revision: "rev-1",
    },
  };
}

function makeChain(result: { data: unknown; error: unknown; count?: number }) {
  const singleData: unknown = Array.isArray(result.data)
    ? (result.data[0] ?? null)
    : result.data;

  class Query extends SupabaseQuery<typeof result> {
    select = (_columns: string) => this;
    eq = () => this;
    neq = () => this;
    in = () => this;
    gte = () => this;
    order = () => this;
    range = () => this;
    limit = () => this;

    single = async () => ({ data: singleData, error: result.error });

    maybeSingle = async () => ({ data: singleData, error: result.error });

    protected result() {
      return Promise.resolve(result);
    }
  }

  return new Query();
}

const AUTHOR_ROW = {
  user_id: USER_ID,
  profile_id: PROFILE_ID,
  first_name: "Ada",
  last_name: "Lovelace",
  full_name: "Ada Lovelace",
  avatar_url: null,
};

const COMMENT_ROW = {
  id: COMMENT_ID,
  post_id: POST_ID,
  user_id: USER_ID,
  parent_id: null,
  content: "Hello",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  tenant_id: TENANT_ID,
  post: {
    id: POST_ID,
    content: "Post",
    missionary_id: null,
    tenant_id: TENANT_ID,
  },
};

function rpcAnswer(fn: string) {
  switch (fn) {
    case "admin_comment_authors": {
      return { data: [AUTHOR_ROW], error: null };
    }

    case "update_admin_post_comment": {
      return { data: { ...COMMENT_ROW, content: "Edited" }, error: null };
    }

    case "delete_admin_post_comment_thread": {
      return { data: { deleted: 1 }, error: null };
    }

    case "admin_missionary_directory_rows": {
      return { data: [], error: null };
    }

    case "upsert_admin_location": {
      return { data: { id: LOCATION_ID, title: "Base" }, error: null };
    }

    case "delete_admin_location": {
      return { data: { deleted: true }, error: null };
    }

    case "admin_workflow_run_summaries": {
      return { data: [], error: null };
    }

    case "upsert_workflow_notification_policy": {
      return { data: null, error: null };
    }

    case "disconnect_tenant_email_settings": {
      return { data: null, error: null };
    }

    default: {
      return { data: [], error: null };
    }
  }
}

function request(path: string, init?: { method?: string; body?: unknown }) {
  return new NextRequest(`http://localhost${path}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? AUTH_HEADERS : JSON_AUTH_HEADERS,
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function rpcCalls(fn: string) {
  return mocks.sessionRpc.mock.calls.filter(([name]) => name === fn);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAdminClient.mockImplementation(() => {
    throw new Error("FORBIDDEN_ADMIN_CLIENT_CALL");
  });
  mocks.createAdminClient.mockImplementation(() => {
    throw new Error("FORBIDDEN_ADMIN_CLIENT_CALL");
  });
  mocks.sessionFrom.mockImplementation((table: string) =>
    table === "post_comments"
      ? makeChain({ data: [COMMENT_ROW], error: null, count: 1 })
      : makeChain({ data: [], error: null }),
  );
  mocks.sessionRpc.mockImplementation((fn: string) =>
    Promise.resolve(rpcAnswer(fn)),
  );
  mocks.createRequestSessionClient.mockResolvedValue({
    from: mocks.sessionFrom,
    rpc: mocks.sessionRpc,
    auth: {
      getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }),
    },
  });
});

function expectNoAdminClient() {
  expect(mocks.getAdminClient).not.toHaveBeenCalled();
  expect(mocks.createAdminClient).not.toHaveBeenCalled();
}

describe("AL-2677 WP4b Wave 3 staff settings and ops handlers run on the session client", () => {
  it("reads and moderates comments through the session client and the author reader", async () => {
    mocks.getAuthContext.mockResolvedValue(makeAuth("staff"));

    const index =
      await import("../../../../packages/api/src/admin/comments/index");

    const list = await index.GET(request("/api/admin/comments"));
    expect(list.status).toBe(200);

    const listed = z
      .object({
        comments: z.array(
          z.object({
            author: z
              .looseObject({ id: z.string(), full_name: z.string() })
              .nullable(),
          }),
        ),
        total: z.number(),
      })
      .parse(await list.json());

    expect(listed.total).toBe(1);
    expect(listed.comments[0]?.author).toMatchObject({
      id: PROFILE_ID,
      full_name: "Ada Lovelace",
    });
    expect(rpcCalls("admin_comment_authors")[0]?.[1]).toEqual({
      p_user_ids: [USER_ID],
    });

    const comment =
      await import("../../../../packages/api/src/admin/comments/comment");

    const params = { params: Promise.resolve({ commentId: COMMENT_ID }) };

    const patched = await comment.PATCH(
      request(`/api/admin/comments/${COMMENT_ID}`, {
        method: "PATCH",
        body: { content: "Edited" },
      }),
      params,
    );

    expect(patched.status).toBe(200);
    expect(rpcCalls("update_admin_post_comment")[0]?.[1]).toEqual({
      p_tenant_id: TENANT_ID,
      p_comment_id: COMMENT_ID,
      p_content: "Edited",
    });

    const removed = await comment.DELETE(
      request(`/api/admin/comments/${COMMENT_ID}`, { method: "DELETE" }),
      { params: Promise.resolve({ commentId: COMMENT_ID }) },
    );

    expect(removed.status).toBe(200);
    expect(rpcCalls("delete_admin_post_comment_thread")[0]?.[1]).toMatchObject({
      p_tenant_id: TENANT_ID,
      p_comment_id: COMMENT_ID,
    });
    expectNoAdminClient();
  });

  it("answers 404 when the comment command reports no row in the caller's tenant", async () => {
    mocks.getAuthContext.mockResolvedValue(makeAuth("staff"));
    mocks.sessionRpc.mockImplementation((fn: string) =>
      Promise.resolve(
        fn === "update_admin_post_comment" ||
          fn === "delete_admin_post_comment_thread"
          ? {
              data: null,
              error: { code: "P0002", message: "Comment not found." },
            }
          : rpcAnswer(fn),
      ),
    );

    const comment =
      await import("../../../../packages/api/src/admin/comments/comment");

    const patched = await comment.PATCH(
      request(`/api/admin/comments/${COMMENT_ID}`, {
        method: "PATCH",
        body: { content: "Edited" },
      }),
      { params: Promise.resolve({ commentId: COMMENT_ID }) },
    );

    expect(patched.status).toBe(404);

    const removed = await comment.DELETE(
      request(`/api/admin/comments/${COMMENT_ID}`, { method: "DELETE" }),
      { params: Promise.resolve({ commentId: COMMENT_ID }) },
    );

    expect(removed.status).toBe(404);
    expectNoAdminClient();
  });

  it("refuses a donor before any comment data is read", async () => {
    mocks.getAuthContext.mockResolvedValue(makeAuth("donor"));

    const index =
      await import("../../../../packages/api/src/admin/comments/index");

    expect((await index.GET(request("/api/admin/comments"))).status).toBe(403);
    expect(mocks.sessionFrom).not.toHaveBeenCalled();
    expectNoAdminClient();
  });

  it("reads and writes locations through tenant-bound commands", async () => {
    mocks.getAuthContext.mockResolvedValue(makeAuth("staff"));

    const locations =
      await import("../../../../packages/api/src/admin/locations/index");

    expect((await locations.GET(request("/api/admin/locations"))).status).toBe(
      200,
    );

    const saved = await locations.POST(
      request("/api/admin/locations", {
        method: "POST",
        body: {
          title: "Base",
          lat: 1,
          lng: 2,
          type: "custom",
          status: "draft",
        },
      }),
    );

    expect(saved.status).toBe(200);
    expect(rpcCalls("upsert_admin_location")[0]?.[1]).toMatchObject({
      p_tenant_id: TENANT_ID,
      p_location_id: null,
      p_title: "Base",
    });

    const deleted = await locations.DELETE(
      request("/api/admin/locations", {
        method: "DELETE",
        body: { id: LOCATION_ID },
      }),
    );

    expect(deleted.status).toBe(200);
    expect(rpcCalls("delete_admin_location")[0]?.[1]).toEqual({
      p_tenant_id: TENANT_ID,
      p_location_id: LOCATION_ID,
    });
    expectNoAdminClient();
  });

  it("serves workflow summaries to staff and the notification policy to the administrator", async () => {
    mocks.getAuthContext.mockResolvedValue(makeAuth("staff"));

    const summaries =
      await import("../../../../packages/api/src/admin/workflows/summaries");

    expect((await summaries.GET(request("/api/admin/workflows"))).status).toBe(
      200,
    );
    expect(rpcCalls("admin_workflow_run_summaries")).toHaveLength(1);

    const policy =
      await import("../../../../packages/api/src/admin/workflows/notification-policy");

    expect(
      (await policy.GET(request("/api/admin/workflows/notification-policy")))
        .status,
    ).toBe(403);

    mocks.getAuthContext.mockResolvedValue(makeAuth("admin"));
    expect(
      (await policy.GET(request("/api/admin/workflows/notification-policy")))
        .status,
    ).toBe(200);

    const put = await policy.PUT(
      request("/api/admin/workflows/notification-policy", {
        method: "PUT",
        body: { urgentOnRetry: ["giving"] },
      }),
    );

    expect(put.status).toBe(200);
    expect(rpcCalls("upsert_workflow_notification_policy")[0]?.[1]).toEqual({
      p_tenant_id: TENANT_ID,
      p_overrides: { urgentOnRetry: ["giving"] },
    });
    expectNoAdminClient();
  });

  it("keeps automations, PDF templates, email templates and the Resend connection with the tenant administrator", async () => {
    const automations =
      await import("../../../../packages/api/src/admin/mission-control-automations/route");

    const pdf =
      await import("../../../../packages/api/src/pdf-templates/index");

    const templates =
      await import("../../../../packages/api/src/email/templates");

    const connect = await import("../../../../packages/api/src/email/connect");

    mocks.getAuthContext.mockResolvedValue(makeAuth("staff"));

    for (const handler of [
      () => automations.GET(request("/api/admin/automations")),
      () => pdf.GET(request("/api/pdf-templates")),
      () => templates.GET(request("/api/email/templates")),
      () => connect.GET(request("/api/email/connect")),
    ]) {
      expect((await handler()).status).toBe(403);
    }

    expect(mocks.sessionFrom).not.toHaveBeenCalled();

    mocks.getAuthContext.mockResolvedValue(makeAuth("admin"));
    expect(
      (await automations.GET(request("/api/admin/automations"))).status,
    ).toBe(200);
    expect((await pdf.GET(request("/api/pdf-templates"))).status).toBe(200);
    expect((await templates.GET(request("/api/email/templates"))).status).toBe(
      200,
    );
    expect((await connect.GET(request("/api/email/connect"))).status).toBe(200);

    const disconnected = await connect.DELETE(
      request("/api/email/connect", { method: "DELETE" }),
    );

    expect(disconnected.status).toBe(200);
    expect(rpcCalls("disconnect_tenant_email_settings")[0]?.[1]).toEqual({
      p_tenant_id: TENANT_ID,
    });
    expectNoAdminClient();
  });

  it("never selects the stored Resend key through the session client", async () => {
    mocks.getAuthContext.mockResolvedValue(makeAuth("admin"));
    const selects: string[] = [];
    mocks.sessionFrom.mockImplementation(() => {
      const chain = makeChain({ data: null, error: null });
      const select = chain.select;
      chain.select = (columns: string) => {
        selects.push(columns);

        return select(columns);
      };

      return chain;
    });
    const connect = await import("../../../../packages/api/src/email/connect");
    expect((await connect.GET(request("/api/email/connect"))).status).toBe(200);
    expect(selects.length).toBeGreaterThan(0);

    for (const columns of selects) {
      expect(columns).not.toContain("resend_api_key_encrypted");
      expect(columns).not.toBe("*");
    }

    expectNoAdminClient();
  });
});
