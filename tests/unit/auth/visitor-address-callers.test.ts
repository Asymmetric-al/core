import { z } from "zod";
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

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://audit.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-audit-key");
});

const rpc = vi.fn<(name: string, args: unknown) => void>();

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Deleting the missionary post revalidates its tag after the command, but the direct handler has no Next incremental cache.
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
}));

const STAFF_AUTH = {
  isAuthenticated: true,
  tenantId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  profileId: "profile-1",
  role: "admin" as const,
  email: "staff@example.test",
  memberships: [],
  assignment: {
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    assignmentId: "00000000-0000-4000-8000-000000000003",
    revision: "1",
    membershipRole: "staff" as const,
    staffRole: "development",
    isTenantAdmin: true,
  },
} satisfies AuthenticatedContext;

const ROOT = "https://caller.example.test";
const unexpected: string[] = [];
let membership: "staff" | "missionary";

function sessionHeaders() {
  return {
    authorization: "Bearer fixture",
    "x-asym-role-class": membership,
    "x-asym-name-tenant": STAFF_AUTH.tenantId,
    "x-asym-name-generation": "1",
    "x-asym-scope-generation": "1",
  };
}

async function send(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const endpoint = `${request.method} ${request.url}`;
  const { tenantId, userId, profileId, assignment } = STAFF_AUTH;

  if (
    endpoint ===
      "POST https://audit.example.test/rest/v1/rpc/record_export_audit" &&
    request.headers.get("apikey") === "fixture-audit-key" &&
    request.headers.get("authorization") === "Bearer fixture-audit-key"
  ) {
    rpc("record_export_audit", await request.json());

    return Response.json(true);
  }

  if (
    request.headers.get("apikey") === "fixture-public-key" &&
    request.headers.get("authorization") === "Bearer fixture"
  ) {
    if (endpoint === `GET ${ROOT}/auth/v1/user`) {
      return Response.json({ id: userId, email: STAFF_AUTH.email });
    }

    if (
      endpoint === `GET ${ROOT}/rest/v1/profiles?select=id&user_id=eq.${userId}`
    ) {
      return Response.json({ id: profileId });
    }

    if (
      endpoint === `POST ${ROOT}/rest/v1/rpc/current_user_assignments` &&
      (await request.text()) === "{}"
    ) {
      return Response.json([
        {
          id: assignment.assignmentId,
          user_id: userId,
          tenant_id: tenantId,
          role: membership,
          staff_role: membership === "staff" ? assignment.staffRole : null,
          is_tenant_admin: membership === "staff",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ]);
    }

    const name =
      membership === "staff"
        ? "delete_admin_post_comment_thread"
        : "delete_own_ministry_update";

    if (
      endpoint === `POST ${ROOT}/rest/v1/rpc/${name}` &&
      request.headers.get("x-asym-tenant") === tenantId &&
      request.headers.get("x-asym-assignment") === assignment.assignmentId
    ) {
      const args: unknown = await request.json();
      z.object({ p_tenant_id: z.literal(tenantId) }).parse(args);
      rpc(name, args);

      return Response.json(true);
    }
  }

  unexpected.push(endpoint);
  throw new Error("Unexpected visitor address request");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ROOT);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "fixture-public-key");
  vi.stubGlobal("fetch", vi.fn(send));
  membership = "staff";
});

afterEach(() => {
  const results = vi.mocked(fetch).mock.settledResults;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
  assert.deepEqual(
    results.filter((result) => result.type !== "fulfilled"),
    [],
  );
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
          ...sessionHeaders(),
          "x-forwarded-for": "198.51.100.99, 10.0.0.1",
          "x-asym-front-visitor": "198.51.100.7",
        },
      },
    );

    const res = await deleteComment(req, {
      params: Promise.resolve({ commentId: "c1" }),
    });

    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "delete_admin_post_comment_thread",
      expect.objectContaining({ p_ip_address: "198.51.100.7" }),
    );

    rpc.mockClear();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const rawReq = new NextRequest(
      "https://admin.example.test/api/admin/comments/c1",
      {
        method: "DELETE",
        headers: {
          ...sessionHeaders(),
          "x-forwarded-for": "spoofed-value, 198.51.100.7",
        },
      },
    );

    await deleteComment(rawReq, {
      params: Promise.resolve({ commentId: "c1" }),
    });
    expect(rpc).toHaveBeenCalledWith(
      "delete_admin_post_comment_thread",
      expect.objectContaining({ p_ip_address: null }),
    );
  });

  it("post DELETE ignores spoofed x-forwarded-for behind the front and rejects unvalidated raw lists", async () => {
    membership = "missionary";
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    const postId = "11111111-1111-4111-8111-111111111111";

    const req = new NextRequest(
      `https://missionary.example.test/api/posts/${postId}`,
      {
        method: "DELETE",
        headers: {
          ...sessionHeaders(),
          "x-forwarded-for": "198.51.100.99, 10.0.0.1",
          "x-asym-front-visitor": "203.0.113.11",
        },
      },
    );

    const res = await deletePost(req, {
      params: Promise.resolve({ postId }),
    });

    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "delete_own_ministry_update",
      expect.objectContaining({ p_ip_address: "203.0.113.11" }),
    );

    rpc.mockClear();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const rawReq = new NextRequest(
      `https://missionary.example.test/api/posts/${postId}`,
      {
        method: "DELETE",
        headers: {
          ...sessionHeaders(),
          "x-forwarded-for": "198.51.100.8, 10.0.0.2",
        },
      },
    );

    await deletePost(rawReq, {
      params: Promise.resolve({ postId }),
    });
    expect(rpc).toHaveBeenCalledWith(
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
    expect(rpc).toHaveBeenCalledWith(
      "record_export_audit",
      expect.objectContaining({ p_ip_address: "198.51.100.42" }),
    );

    rpc.mockClear();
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
    expect(rpc).toHaveBeenCalledWith(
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
