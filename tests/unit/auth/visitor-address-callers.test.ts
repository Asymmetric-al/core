import { existsSync } from "node:fs";

import type { AuthenticatedContext } from "../../../packages/auth/context";
import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DELETE as deleteComment } from "../../../packages/api/src/admin/comments/comment";
import { createGuestIntakeHandler } from "../../../packages/api/src/donate/guest/intake-handler";
import { DELETE as deletePost } from "../../../packages/api/src/posts/post";
import { createAuditLogger } from "../../../packages/lib/audit/logger";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn<
    (name: string, args: unknown) => Promise<{ data: boolean; error: null }>
  >(),
  insert: vi.fn(),
  getAuthContext: vi.fn(),
  single: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@asym/auth/context")>();

  return {
    ...actual,
    getAuthContext: mocks.getAuthContext,
    requireAuth: () => undefined,
    requireCapability: () => undefined,
    requireRoleClass: () => undefined,
  };
});

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: {
      rpc: mocks.rpc,
      from: () => ({
        insert: mocks.insert,
        select: () => ({
          eq: () => ({
            single: mocks.single,
            eq: () => ({ single: mocks.single }),
          }),
        }),
      }),
    },
    error: null,
  }),
  createAdminClient: () => ({
    from: () => ({ insert: mocks.insert }),
    rpc: mocks.rpc,
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Deleting the missionary post revalidates its tag after the command, but the direct handler has no Next incremental cache.
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
}));

const STAFF_AUTH = {
  isAuthenticated: true,
  tenantId: "tenant-1",
  userId: "user-1",
  profileId: "profile-1",
  role: "admin" as const,
  email: "staff@example.test",
  memberships: [],
  assignment: {
    tenantId: "tenant-1",
    userId: "user-1",
    assignmentId: "assignment-1",
    revision: "1",
    membershipRole: "staff" as const,
    staffRole: null,
    isTenantAdmin: true,
  },
} satisfies AuthenticatedContext;

const MISSIONARY_AUTH = {
  ...STAFF_AUTH,
  role: "missionary" as const,
  assignment: {
    ...STAFF_AUTH.assignment,
    membershipRole: "missionary" as const,
    isTenantAdmin: false,
  },
};

const unexpected: string[] = [];

async function send(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);

  if (
    request.method === "POST" &&
    request.headers.get("apikey") === "fixture-public-key" &&
    request.headers.get("authorization") === "Bearer fixture" &&
    request.headers.get("x-asym-tenant") === STAFF_AUTH.tenantId &&
    request.headers.get("x-asym-assignment") ===
      STAFF_AUTH.assignment.assignmentId
  ) {
    for (const name of [
      "delete_admin_post_comment_thread",
      "delete_own_ministry_update",
    ]) {
      if (request.url === `https://caller.example.test/rest/v1/rpc/${name}`) {
        const args: unknown = await request.json();
        const result = await mocks.rpc(name, args);

        return Response.json(result.data);
      }
    }
  }

  unexpected.push(request.url);
  throw new Error("Unexpected visitor address request");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://caller.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "fixture-public-key");
  vi.stubGlobal("fetch", send);
  mocks.rpc.mockResolvedValue({ data: true, error: null });
  mocks.insert.mockResolvedValue({ error: null });
  mocks.single.mockResolvedValue({
    data: {
      id: "profile-1",
      tenant_id: "tenant-1",
      email: "staff@example.test",
      first_name: "Ada",
      last_name: "Staff",
      role: "admin",
      avatar_url: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      mission_field: "Kenya",
      funding_goal: 1000,
      current_funding: 500,
      worker_public_profile: null,
      worker_public_name: "Ada",
      profile: { id: "profile-1" },
    },
    error: null,
  });
  mocks.getAuthContext.mockResolvedValue(STAFF_AUTH);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("unified trusted visitor IP reader across all five callers (AL-2671 N6 part 3e)", () => {
  it("comment DELETE ignores spoofed x-forwarded-for behind the front and rejects unvalidated raw lists (D-18: AL-2677 WP4b Wave 3: the delete runs as the caller's delete_admin_post_comment_thread command)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

    const req = new NextRequest(
      "https://admin.example.test/api/admin/comments/c1",
      {
        method: "DELETE",
        headers: {
          authorization: "Bearer fixture",
          "x-forwarded-for": "198.51.100.99, 10.0.0.1",
          "x-asym-front-visitor": "198.51.100.7",
        },
      },
    );

    const res = await deleteComment(req, {
      params: Promise.resolve({ commentId: "c1" }),
    });

    expect(res.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "delete_admin_post_comment_thread",
      expect.objectContaining({ p_ip_address: "198.51.100.7" }),
    );

    mocks.rpc.mockClear();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const rawReq = new NextRequest(
      "https://admin.example.test/api/admin/comments/c1",
      {
        method: "DELETE",
        headers: {
          authorization: "Bearer fixture",
          "x-forwarded-for": "spoofed-value, 198.51.100.7",
        },
      },
    );

    await deleteComment(rawReq, {
      params: Promise.resolve({ commentId: "c1" }),
    });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "delete_admin_post_comment_thread",
      expect.objectContaining({ p_ip_address: null }),
    );
  });

  it("post DELETE ignores spoofed x-forwarded-for behind the front and rejects unvalidated raw lists", async () => {
    mocks.getAuthContext.mockResolvedValue(MISSIONARY_AUTH);
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    const postId = "11111111-1111-4111-8111-111111111111";

    const req = new NextRequest(
      `https://missionary.example.test/api/posts/${postId}`,
      {
        method: "DELETE",
        headers: {
          authorization: "Bearer fixture",
          "x-forwarded-for": "198.51.100.99, 10.0.0.1",
          "x-asym-front-visitor": "203.0.113.11",
        },
      },
    );

    const res = await deletePost(req, {
      params: Promise.resolve({ postId }),
    });

    expect(res.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "delete_own_ministry_update",
      expect.objectContaining({ p_ip_address: "203.0.113.11" }),
    );

    mocks.rpc.mockClear();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const rawReq = new NextRequest(
      `https://missionary.example.test/api/posts/${postId}`,
      {
        method: "DELETE",
        headers: {
          authorization: "Bearer fixture",
          "x-forwarded-for": "198.51.100.8, 10.0.0.2",
        },
      },
    );

    await deletePost(rawReq, {
      params: Promise.resolve({ postId }),
    });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "delete_own_ministry_update",
      expect.objectContaining({ p_ip_address: "198.51.100.8" }),
    );
  });

  it("audit logger ignores spoofed x-forwarded-for and x-real-ip behind the front and never reads x-real-ip (D-18: AL-2677 WP4b Wave 3 ruling 2: the logger records exports through record_export_audit)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

    const req = new Request("https://admin.example.test/api/admin/action", {
      method: "POST",
      headers: {
        "x-forwarded-for": "198.51.100.99, 10.0.0.1",
        "x-real-ip": "203.0.113.88",
        "x-asym-front-visitor": "198.51.100.42",
      },
    });

    await createAuditLogger(STAFF_AUTH, req).logExport(
      "crm_export_created",
      "crm_report",
    );
    expect(mocks.rpc).toHaveBeenCalledWith(
      "record_export_audit",
      expect.objectContaining({ p_ip_address: "198.51.100.42" }),
    );

    mocks.rpc.mockClear();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const realIpOnly = new Request(
      "https://admin.example.test/api/admin/action",
      {
        method: "POST",
        headers: { "x-real-ip": "203.0.113.88" },
      },
    );

    await createAuditLogger(STAFF_AUTH, realIpOnly).logExport(
      "crm_export_created",
      "crm_report",
    );
    expect(mocks.rpc).toHaveBeenCalledWith(
      "record_export_audit",
      expect.objectContaining({ p_ip_address: null }),
    );
  });

  it("GraphQL mutations no longer exist to read a visitor address (AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, and with it updateMyProfile, deletePost and updateMissionaryProfile)", () => {
    expect(
      existsSync(
        new URL("../../../packages/graphql/handler.ts", import.meta.url),
      ),
    ).toBe(false);
  });

  it("guest intake handler rejects spoofed non-IP x-forwarded-for and reads signed front visitor when behind front", async () => {
    const challengeIps: (string | null)[] = [];

    const handler = createGuestIntakeHandler({
      enabled: () => true,
      challengeSecret: () => "1x0000000000000000000000000000000AA",
      isHomeHost: async () => true,
      resolveActor: async () => null,
      verifyChallenge: async (input) => {
        challengeIps.push(input.remoteIp);

        return { ok: true as const };
      },
      rpc: () => async (fn: string) => {
        if (fn === "take_intake_attempt") {
          return {
            data: { admitted: true, retry_after_seconds: null },
            error: null,
          };
        }

        return {
          data: {
            outcome: "created",
            donation_id: "33333333-3333-4333-8333-333333333333",
            operation_id: "44444444-4444-4444-8444-444444444444",
            tenant_id: "55555555-5555-4555-8555-555555555555",
            amount: 1000,
            currency: "usd",
            provider_account: "acct_1",
            payment_intent: null,
            gift_state: "open",
          },
          error: null,
        };
      },
      sendFirst: async () => ({ paymentIntentId: "pi_1" }),
      clientSecret: async () => "pi_1_secret_1",
    });

    const payload = JSON.stringify({
      key: "browser-key-0001",
      lines: [
        { fundId: "11111111-1111-4111-8111-111111111111", amountCents: 1000 },
      ],
      coverFees: false,
      paymentMethod: "card",
      isAnonymous: false,
      contact: {
        email: "gail@example.test",
        firstName: "Gail",
        lastName: "Guest",
      },
      challengeToken: "token-1",
    });

    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const res1 = await handler(
      new Request("https://give.example.org/api/donate", {
        method: "POST",
        headers: {
          host: "give.example.org",
          "content-type": "application/json",
          "x-forwarded-for": "spoofed-host, 198.51.100.4",
        },
        body: payload,
      }),
    );

    expect(res1.status).toBe(503);
    expect(challengeIps).toHaveLength(0);

    const res2 = await handler(
      new Request("https://give.example.org/api/donate", {
        method: "POST",
        headers: {
          host: "give.example.org",
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.4:54321, 10.0.0.1",
        },
        body: payload,
      }),
    );

    expect(res2.status).toBe(200);
    expect(challengeIps.at(-1)).toBe("198.51.100.4");

    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

    const res3 = await handler(
      new Request("https://give.example.org/api/donate", {
        method: "POST",
        headers: {
          host: "give.example.org",
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.99, 10.0.0.1",
          "x-asym-front-visitor": "203.0.113.88",
        },
        body: payload,
      }),
    );

    expect(res3.status).toBe(200);
    expect(challengeIps.at(-1)).toBe("203.0.113.88");
  });
});
