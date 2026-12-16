import { z } from "zod";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as revokeMembershipPOST } from "../../../../../packages/api/src/admin/members/revoke";
import { POST as changeRolePOST } from "../../../../../packages/api/src/admin/members/role";
import { POST as cleanupDemoUsersPOST } from "../../../../../packages/api/src/auth/cleanup-demo-users";
import { GET as postCommentsGET } from "../../../../../packages/api/src/posts/comments";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import type { AuthContext } from "../../../../../packages/auth/context";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000000b2";
const TARGET_ROW = "00000000-0000-4000-8000-00000000a0a3";
const POST_ID = "50000000-0000-4000-8000-000000000001";
const OTHER_POST_ID = "50000000-0000-4000-8000-000000000002";
const DEMO_USER_ID = "60000000-0000-4000-8000-000000000001";
const OTHER_USER_ID = "60000000-0000-4000-8000-000000000002";

const state = vi.hoisted(() => ({
  auth: vi.fn(),
  sessionClient: vi.fn(),
  serverClient: vi.fn(),
  adminClient: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("CRON_SECRET", "cron-secret-value");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

vi.mock("@asym/auth/staff-session", () => ({
  readStaffSession: async () => ({
    state: "active",
    userId: "00000000-0000-4000-9000-000000000001",
    sessionId: "session-1",
    proof: "password",
  }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../../packages/auth/context")
  >()),
  getAuthContext: state.auth,
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: state.serverClient,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: state.adminClient,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({ log: vi.fn() })),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({
  captureError: vi.fn(),
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: state.sessionClient,
  }),
);

function makeAdminAuth(): AuthContext {
  return {
    userId: "00000000-0000-4000-9000-000000000001",
    email: "admin@example.test",
    tenantId: TENANT,
    role: "admin",
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-00000000a0a1",
      userId: "00000000-0000-4000-9000-000000000001",
      tenantId: TENANT,
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
    },
    assignmentDenial: null,
    profileId: "00000000-0000-4000-8000-000000000001",
    isAuthenticated: true,
  } satisfies AuthContext;
}

function roleRequest() {
  return new NextRequest("https://admin.asymmetric.al/api/admin/members/role", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer member-command-fixture",
    },
    body: JSON.stringify({
      membershipId: TARGET_ROW,
      role: "staff",
      staffRole: "finance",
      isTenantAdmin: false,
      reason: "Role review",
      expectedUpdatedAt: "2026-11-23T09:00:00.000Z",
    }),
  });
}

function revokeRequest() {
  return new NextRequest(
    "https://admin.asymmetric.al/api/admin/members/revoke",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer member-command-fixture",
      },
      body: JSON.stringify({
        membershipId: TARGET_ROW,
        reason: "Role review",
      }),
    },
  );
}

describe("handler database error sanitization regressions (AL-2671)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.auth.mockResolvedValue(makeAdminAuth());
  });

  it.each([
    {
      code: "40001",
      expectedStatus: 409,
      expectedCode: "CONCURRENT_MODIFICATION",
      rawMessage:
        'could not serialize access due to concurrent update on table "tenant_memberships"',
    },
    {
      code: "23505",
      expectedStatus: 409,
      expectedCode: "DUPLICATE_ROLE",
      rawMessage:
        'duplicate key value violates unique constraint "tenant_memberships_unique_role_idx"',
    },
    {
      code: "42501",
      expectedStatus: 403,
      expectedCode: undefined,
      rawMessage:
        'new row violates row-level security policy for table "tenant_memberships"',
    },
    {
      code: "P0002",
      expectedStatus: 404,
      expectedCode: undefined,
      rawMessage:
        'membership row 00000000-0000-4000-8000-00000000a0a3 not found in "tenant_memberships"',
    },
    {
      code: "22023",
      expectedStatus: 400,
      expectedCode: undefined,
      rawMessage:
        'invalid parameter value for column "staff_role" on table "tenant_memberships"',
    },
    {
      code: "XX000",
      expectedStatus: 500,
      expectedCode: undefined,
      rawMessage:
        'internal relation "tenant_memberships_audit" trigger crashed',
    },
  ])(
    "POST /api/admin/members/role never leaks raw PostgreSQL message for code $code",
    async ({ code, expectedStatus, expectedCode, rawMessage }) => {
      const consoleSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

      try {
        state.sessionClient.mockResolvedValue({
          rpc: vi.fn().mockResolvedValue({
            data: null,
            error: {
              code,
              message: rawMessage,
              details: "Key (email)=(secret@example.test) already exists.",
            },
          }),
        });

        const response = await changeRolePOST(roleRequest());
        expect(response.status).toBe(expectedStatus);
        const rawBody = await response.text();
        expect(rawBody).not.toContain("tenant_memberships");
        expect(rawBody).not.toContain("secret@example.test");
        expect(rawBody).not.toContain(rawMessage);

        const parsed = z
          .object({ error: z.string(), code: z.string().optional() })
          .parse(JSON.parse(rawBody));

        expect(parsed.error.length).toBeGreaterThan(0);

        if (expectedCode) {
          expect(parsed.code).toBe(expectedCode);
        }

        const logged = JSON.stringify(consoleSpy.mock.calls);
        expect(logged).not.toContain("secret@example.test");
        expect(logged).not.toContain("tenant_memberships");
        expect(logged).not.toContain(rawMessage);
      } finally {
        consoleSpy.mockRestore();
      }
    },
  );

  it("POST /api/admin/members/role preserves databaseStaffRefusal responses", async () => {
    state.sessionClient.mockResolvedValue({
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: {
          code: "42501",
          hint: "FRESH_PROOF_REQUIRED",
          message: "raw rls detail that must stay hidden",
        },
      }),
    });

    const response = await changeRolePOST(roleRequest());
    expect(response.status).toBe(403);
    const body: unknown = await response.json();
    expect(body).toMatchObject({
      code: "FRESH_PROOF_REQUIRED",
      error: "Confirm your identity to continue.",
    });
    expect(JSON.stringify(body)).not.toContain("raw rls detail");
  });

  it("POST /api/admin/members/role and /revoke return the fixed allowlisted last-administrator refusal without echoing raw text", async () => {
    const rpcMock = vi.fn().mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message:
          "This is the organization's last administrator; make someone else an administrator first (extra internal detail)",
      },
    });

    state.sessionClient.mockResolvedValue({ rpc: rpcMock });

    const roleRes = await changeRolePOST(roleRequest());
    expect(roleRes.status).toBe(403);
    const roleBody = await roleRes.text();
    expect(roleBody).not.toContain("extra internal detail");
    expect(JSON.parse(roleBody)).toMatchObject({
      error:
        "This is the organization's last administrator; make someone else an administrator first",
    });

    const revokeRes = await revokeMembershipPOST(revokeRequest());
    expect(revokeRes.status).toBe(403);
    const revokeBody = await revokeRes.text();
    expect(revokeBody).not.toContain("extra internal detail");
    expect(JSON.parse(revokeBody)).toMatchObject({
      error:
        "This is the organization's last administrator; make someone else an administrator first",
    });
  });

  it("GET /api/posts/[postId]/comments strips raw PostgreSQL details from logs and never returns raw database text", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      const postError = {
        code: "42501",
        message: 'permission denied for table "posts"',
        details: "Key (email)=(secret@example.test) already exists.",
      };

      const failingPostsClient = strictTableClient(
        {
          posts: [
            { id: POST_ID, tenant_id: TENANT },
            { id: OTHER_POST_ID, tenant_id: OTHER_TENANT },
          ],
        },
        { failures: { posts: postError } },
      );

      state.sessionClient.mockResolvedValue({
        ...failingPostsClient,
        rpc: vi.fn(),
      });

      const response = await postCommentsGET(
        new NextRequest(`http://localhost/api/posts/${POST_ID}/comments`),
        { params: Promise.resolve({ postId: POST_ID }) },
      );

      expect(response.status).toBe(500);
      const rawBody = await response.text();
      expect(rawBody).not.toContain("permission denied");
      expect(rawBody).not.toContain("secret@example.test");
      expect(consoleSpy).toHaveBeenCalledOnce();
      const logged = JSON.stringify(consoleSpy.mock.calls);
      expect(logged).not.toContain("secret@example.test");
      expect(logged).not.toContain("permission denied");
      expect(logged).toContain("42501");

      consoleSpy.mockClear();

      const okPostsClient = strictTableClient({
        posts: [
          { id: POST_ID, tenant_id: TENANT },
          { id: POST_ID, tenant_id: OTHER_TENANT },
        ],
      });

      state.sessionClient.mockResolvedValue({
        ...okPostsClient,
        rpc: vi.fn().mockResolvedValue({
          data: null,
          error: {
            code: "42501",
            message:
              'new row violates row-level security policy for table "post_comments"',
            details: "Key (user_id)=(hidden-user-secret) denied.",
          },
        }),
      });

      const rpcFailRes = await postCommentsGET(
        new NextRequest(`http://localhost/api/posts/${POST_ID}/comments`),
        { params: Promise.resolve({ postId: POST_ID }) },
      );

      expect(rpcFailRes.status).toBe(500);
      const rpcFailBody = await rpcFailRes.text();
      expect(rpcFailBody).not.toContain("row-level security");
      expect(rpcFailBody).not.toContain("hidden-user-secret");
      const rpcLogged = JSON.stringify(consoleSpy.mock.calls);
      expect(rpcLogged).not.toContain("hidden-user-secret");
      expect(rpcLogged).not.toContain("row-level security");
      expect(rpcLogged).not.toContain("post_comments");
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("POST /api/auth/cleanup-demo-users never leaks raw listUsers or deleteUser database error text or logs raw error details", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      state.adminClient.mockReturnValue({
        client: {
          auth: {
            admin: {
              listUsers: vi.fn().mockResolvedValue({
                data: null,
                error: {
                  code: "XX000",
                  message: 'relation "auth.users" permission failure',
                  details: "Key (email)=(secret@example.test) leaked",
                },
              }),
              deleteUser: vi.fn(),
            },
          },
        },
        error: null,
      });

      const listFailRes = await cleanupDemoUsersPOST(
        new Request("https://example.test/api/auth/cleanup-demo-users", {
          method: "POST",
          headers: { authorization: "Bearer cron-secret-value" },
        }),
      );

      expect(listFailRes.status).toBe(500);
      const listFailBody = await listFailRes.text();
      expect(listFailBody).not.toContain("auth.users");
      expect(listFailBody).not.toContain("secret@example.test");
      expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain(
        "secret@example.test",
      );
      expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain("auth.users");

      consoleSpy.mockClear();
      const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();

      const cleanupTables = strictTableClient({
        account_links: [
          { user_id: OTHER_USER_ID, party_id: "p-1", tenant_id: TENANT },
          { user_id: OTHER_USER_ID, party_id: "p-2", tenant_id: OTHER_TENANT },
        ],
        missionaries: [
          { id: "m-1", profile_id: OTHER_USER_ID, tenant_id: TENANT },
          { id: "m-2", profile_id: OTHER_USER_ID, tenant_id: OTHER_TENANT },
        ],
        donors: [
          { id: "d-1", profile_id: OTHER_USER_ID, tenant_id: TENANT },
          { id: "d-2", profile_id: OTHER_USER_ID, tenant_id: OTHER_TENANT },
        ],
        profiles: [
          { id: OTHER_USER_ID, tenant_id: TENANT },
          {
            id: "60000000-0000-4000-8000-000000000003",
            tenant_id: OTHER_TENANT,
          },
        ],
      });

      state.adminClient.mockReturnValue({
        client: {
          ...cleanupTables,
          rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
          auth: {
            admin: {
              listUsers: vi.fn().mockResolvedValue({
                data: {
                  users: [
                    {
                      id: DEMO_USER_ID,
                      email: "demo-old@example.test",
                      created_at: old,
                    },
                  ],
                },
                error: null,
              }),
              deleteUser: vi.fn().mockResolvedValue({
                error: {
                  code: "23503",
                  message:
                    'update or delete on table "users" violates foreign key constraint "account_links_user_id_fkey"',
                  details: "Key (id)=(secret-id) is still referenced.",
                },
              }),
            },
          },
        },
        error: null,
      });

      const delFailRes = await cleanupDemoUsersPOST(
        new Request("https://example.test/api/auth/cleanup-demo-users", {
          method: "POST",
          headers: { authorization: "Bearer cron-secret-value" },
        }),
      );

      expect(delFailRes.status).toBe(500);
      const delFailBody = await delFailRes.text();
      expect(delFailBody).not.toContain("account_links_user_id_fkey");
      expect(delFailBody).not.toContain("secret-id");
      const delLogged = JSON.stringify(consoleSpy.mock.calls);
      expect(delLogged).not.toContain("secret-id");
      expect(delLogged).not.toContain("account_links_user_id_fkey");
      expect(delLogged).not.toContain("foreign key constraint");
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
