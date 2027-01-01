import { AuthClient } from "@supabase/supabase-js";
import { z } from "zod";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { Caller } from "./admin/organization-funds-fixture";
import { callerFetch } from "./admin/organization-funds-fixture";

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

type SessionRpc = (
  name: string,
  args: unknown,
) => Promise<{ data: unknown; error: unknown }>;

const mocks = {
  sessionFrom: vi.fn<(table: string, columns: string) => void>(),
  sessionRpc: vi.fn<SessionRpc>(),
};

type Role = "admin" | "staff" | "donor";

let roleClass: "staff" | "donor";
const authTransport = vi.fn<typeof fetch>();

async function sessionRequest(url: URL, incoming: Request) {
  const { pathname, searchParams } = url;

  if (incoming.method === "POST" && pathname.startsWith("/rest/v1/rpc/")) {
    const name = pathname.slice("/rest/v1/rpc/".length);
    const answerRpc: SessionRpc = mocks.sessionRpc;
    const { data, error } = await answerRpc(name, await incoming.json());

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  }

  const table = pathname.slice("/rest/v1/".length);
  const columns = searchParams.get("select");

  if (
    incoming.method !== "GET" ||
    !pathname.startsWith("/rest/v1/") ||
    !columns ||
    ![
      "post_comments",
      "workflow_notification_policies",
      "tenant_email_settings",
      "locations",
      "email_templates",
      "pdf_templates",
      "mission_control_automation_rules",
      "mission_control_automation_activity_logs",
    ].includes(table)
  ) {
    throw new Error(`Unexpected data request ${incoming.method} ${pathname}`);
  }

  mocks.sessionFrom(table, columns);

  if (table === "post_comments") {
    return Response.json([COMMENT_ROW], {
      headers: { "content-range": "0-0/1" },
    });
  }

  return Response.json([]);
}

function actAs(role: Role) {
  roleClass = role === "donor" ? "donor" : "staff";

  const caller: Caller = {
    userId: USER_ID,
    profileId: USER_ID,
    tenantId: TENANT_ID,
    email: `${role}@w3.test`,
    role: roleClass,
    assignmentId: ASSIGNMENT_ID,
    staffRole: role === "donor" ? null : "development",
    isTenantAdmin: role === "admin",
    revision: "rev-1",
  };

  const respond = callerFetch(caller, sessionRequest, "test-token");

  authTransport.mockImplementation(async (input, init) => {
    const requestUrl = input instanceof Request ? input.url : input;

    if (new URL(requestUrl).origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
      throw new Error("Unexpected Wave 3 destination");
    }

    return await respond(input, init);
  });
  vi.stubGlobal("fetch", authTransport);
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

    case "admin_inbound_processing_issues":
    case "admin_workflow_run_summaries": {
      return { data: [], error: null };
    }

    case "upsert_workflow_notification_policy": {
      return { data: null, error: null };
    }

    case "check_staff_session": {
      return {
        data: {
          state: "active",
          user_id: USER_ID,
          session_id: "50000000-0000-4000-8000-000000000001",
          proof: "password",
        },
        error: null,
      };
    }

    case "disconnect_tenant_email_after_review": {
      return { data: null, error: null };
    }

    default: {
      throw new Error(`Unexpected session RPC ${fn}`);
    }
  }
}

function request(path: string, init?: { method?: string; body?: unknown }) {
  return new NextRequest(`http://localhost${path}`, {
    method: init?.method ?? "GET",
    headers: {
      ...(init?.body === undefined ? AUTH_HEADERS : JSON_AUTH_HEADERS),
      "x-asym-role-class": roleClass,
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function rpcCalls(fn: string) {
  return mocks.sessionRpc.mock.calls.filter(([name]) => name === fn);
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "wave3-offline-fixture");
  vi.clearAllMocks();
  mocks.sessionFrom.mockReset();
  mocks.sessionRpc.mockImplementation((fn: string) =>
    Promise.resolve(rpcAnswer(fn)),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();

  for (const result of authTransport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error(`Unexpected Wave 3 request: ${String(result.value)}`, {
        cause: result.value,
      });
    }
  }
});

async function expectNoAdminClient() {
  const { getAdminClient, createAdminClient } =
    await import("@asym/database/supabase/admin");

  const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
  const { client, error } = getAdminClient();
  expect(error).toBeNull();
  assert.isNotNull(client);

  expect(
    registrations.mock.contexts,
    "Either admin factory used by a handler would already have cached this client",
  ).toContain(client.auth);
  expect(createAdminClient()).toBe(client);
}

describe("AL-2677 WP4b Wave 3 staff settings and ops handlers run on the session client", () => {
  it("reads and moderates comments through the session client and the author reader", async () => {
    actAs("staff");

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
    await expectNoAdminClient();
  });

  it("answers 404 when the comment command reports no row in the caller's tenant", async () => {
    actAs("staff");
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
    await expectNoAdminClient();
  });

  it("refuses a donor before any comment data is read", async () => {
    actAs("donor");

    const index =
      await import("../../../../packages/api/src/admin/comments/index");

    expect((await index.GET(request("/api/admin/comments"))).status).toBe(403);
    expect(mocks.sessionFrom).not.toHaveBeenCalled();
    await expectNoAdminClient();
  });

  it("reads and writes locations through tenant-bound commands", async () => {
    actAs("staff");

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
    await expectNoAdminClient();
  });

  it("serves workflow summaries to staff and the notification policy to the administrator", async () => {
    actAs("staff");

    const summaries =
      await import("../../../../packages/api/src/admin/workflows/summaries");

    expect((await summaries.GET(request("/api/admin/workflows"))).status).toBe(
      200,
    );
    expect(rpcCalls("admin_workflow_run_summaries")).toHaveLength(1);
    expect(rpcCalls("admin_inbound_processing_issues")).toHaveLength(1);

    const policy =
      await import("../../../../packages/api/src/admin/workflows/notification-policy");

    expect(
      (await policy.GET(request("/api/admin/workflows/notification-policy")))
        .status,
    ).toBe(403);

    actAs("admin");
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
    await expectNoAdminClient();
  });

  it("keeps automations, PDF templates, email templates and the Resend connection with the tenant administrator", async () => {
    const automations =
      await import("../../../../packages/api/src/admin/mission-control-automations/route");

    const pdf =
      await import("../../../../packages/api/src/pdf-templates/index");

    const templates =
      await import("../../../../packages/api/src/email/templates");

    const connect = await import("../../../../packages/api/src/email/connect");

    actAs("staff");

    for (const handler of [
      () => automations.GET(request("/api/admin/automations")),
      () => pdf.GET(request("/api/pdf-templates")),
      () => templates.GET(request("/api/email/templates")),
      () => connect.GET(request("/api/email/connect")),
    ]) {
      expect((await handler()).status).toBe(403);
    }

    expect(mocks.sessionFrom).not.toHaveBeenCalled();

    actAs("admin");
    expect(
      (await automations.GET(request("/api/admin/automations"))).status,
    ).toBe(200);
    expect((await pdf.GET(request("/api/pdf-templates"))).status).toBe(200);
    expect((await templates.GET(request("/api/email/templates"))).status).toBe(
      200,
    );
    expect((await connect.GET(request("/api/email/connect"))).status).toBe(200);

    const reviewed = {
      revision: 6,
      movedDomains: ["help.example.org"],
      waitingMessages: 1000,
      lookupSince: null,
    };

    const disconnected = await connect.DELETE(
      request("/api/email/connect", { method: "DELETE", body: reviewed }),
    );

    expect(disconnected.status).toBe(200);
    expect(rpcCalls("disconnect_tenant_email_after_review")[0]?.[1]).toEqual({
      p_tenant_id: TENANT_ID,
      p_impact: reviewed,
    });
    expect(rpcCalls("disconnect_tenant_email_settings")).toEqual([]);
    await expectNoAdminClient();
  });

  it("never selects the stored Resend key through the session client", async () => {
    actAs("admin");
    const selects: string[] = [];
    mocks.sessionFrom.mockImplementation((_table, columns) => {
      selects.push(columns);
    });
    const connect = await import("../../../../packages/api/src/email/connect");
    expect((await connect.GET(request("/api/email/connect"))).status).toBe(200);
    expect(selects.length).toBeGreaterThan(0);

    for (const columns of selects) {
      expect(columns).not.toContain("resend_api_key_encrypted");
      expect(columns).not.toBe("*");
    }

    await expectNoAdminClient();
  });
});
