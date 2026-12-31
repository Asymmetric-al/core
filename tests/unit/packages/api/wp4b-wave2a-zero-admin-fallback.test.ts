import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { IncrementalCache } from "next/dist/server/lib/incremental-cache";
import { AuthClient } from "@supabase/supabase-js";
import { z } from "zod";
import { NextRequest } from "next/server";
import {
  afterEach,
  aroundEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { administrator, callerFetch } from "./admin/organization-funds-fixture";

import type { Json } from "@asym/database/types";
import { NO_MONTHLY_SUPPORT } from "../../../../packages/api/tests/fixtures/monthly-support";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const ASSIGNMENT_ID = "33333333-3333-4333-8333-333333333333";
const WORKER_ID = "44444444-4444-4444-8444-444444444444";
const DONOR_ID = "55555555-5555-4555-8555-555555555555";
const POST_ID = "66666666-6666-4666-8666-666666666666";
const TASK_ID = "77777777-7777-4777-8777-777777777777";
const REQUEST_ID = "88888888-8888-4888-8888-888888888888";
const PARTY_ID = "99999999-9999-4999-8999-999999999999";

const AUTH_HEADERS = {
  "x-asym-role-class": "",
  authorization: "Bearer test-token",
};

const JSON_AUTH_HEADERS = {
  "x-asym-role-class": "",
  authorization: "Bearer test-token",
  "content-type": "application/json",
};

type Reply = { data: Json; error: { code: string; message: string } | null };

const sessionFrom = vi.fn<(table: string) => Reply>();
const sessionRpc = vi.fn<(name: string) => Promise<Reply>>();

const getAdminClient = vi.fn(() => {
  throw new Error("FORBIDDEN_ADMIN_CLIENT_CALL");
});

async function sessionRequest(url: URL, request: Request) {
  const rpc = url.pathname.startsWith("/rest/v1/rpc/");
  const prefix = rpc ? "/rest/v1/rpc/" : "/rest/v1/";

  if (
    !url.pathname.startsWith(prefix) ||
    request.method !== (rpc ? "POST" : "GET")
  ) {
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`);
  }

  const name = url.pathname.slice(prefix.length);
  const { data, error } = rpc ? await sessionRpc(name) : sessionFrom(name);

  if (error) {
    return Response.json(error, { status: 403 });
  }

  if (
    request.headers.get("accept") === "application/vnd.pgrst.object+json" &&
    Array.isArray(data)
  ) {
    return Response.json(data[0] ?? null);
  }

  return Response.json(data);
}

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      const request = new Request(input, init);

      if (
        new URL(request.url).origin !== process.env.NEXT_PUBLIC_SUPABASE_URL
      ) {
        throw new Error("Unexpected caller origin");
      }

      return await handler(request);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

function installCaller(role: "missionary" | "donor" | "staff") {
  AUTH_HEADERS["x-asym-role-class"] = role;
  JSON_AUTH_HEADERS["x-asym-role-class"] = role;

  vi.stubGlobal(
    "fetch",
    checkedFetch(
      callerFetch(
        {
          ...administrator,
          userId: USER_ID,
          tenantId: TENANT_ID,
          assignmentId: ASSIGNMENT_ID,
          role,
          profileId: USER_ID,
          isTenantAdmin: false,
          staffRole: role === "staff" ? "development" : null,
          revision: "rev-1",
          email: `${role}@w2a.test`,
        },
        sessionRequest,
        "test-token",
      ),
    ),
  );
}

aroundEach(async (run) => {
  vi.resetModules();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-wave-admin");

  const { runWithOperationResources } =
    await import("../../../../packages/api/src/shared/with-operation");

  const { createAuditLogger } = await import("@asym/lib/audit/logger");

  const preview = {
    previewModeId: "unit",
    previewModeSigningKey: "",
    previewModeEncryptionKey: "",
  };

  const prerenderManifest = {
    version: 4 as const,
    routes: {},
    dynamicRoutes: {},
    notFoundRoutes: [],
    preview,
  };

  const incrementalCache = new IncrementalCache({
    dev: false,
    requestHeaders: {},
    flushToDisk: false,
    previewProps: preview,
    prerenderManifest,
  });

  const close: (() => void)[] = [];

  const work = createWorkStore({
    page: "/api/posts/[postId]/route",
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      incrementalCache,
      onClose(notifyClose) {
        close.push(notifyClose);
      },
      waitUntil: undefined,
      onAfterTaskError: undefined,
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 60 } },
      staticPageGenerationTimeout: 60,
      cacheComponents: true,
      validationLevel: "warning",
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
    },
  });

  const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

  try {
    await workAsyncStorage.run(work, () =>
      runWithOperationResources({ createAuditLogger, getAdminClient }, run),
    );

    for (const notifyClose of close) {
      notifyClose();
    }

    const callers = [...registrations.mock.contexts];
    const admin = await import("@asym/database/supabase/admin");
    const client = admin.createAdminClient();
    assert.isNotNull(client);
    assert.include(registrations.mock.contexts, client.auth);
    assert.notInclude(callers, client.auth);
    assert.isEmpty(getAdminClient.mock.calls);
  } finally {
    registrations.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

beforeEach(() => {
  sessionFrom.mockReset();
  sessionRpc.mockReset();
});

afterEach(() => {
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

describe("AL-2677 WP4b Wave 2A zero getAdminClient fallback and refusal hardening", () => {
  const donation = {
    id: "gift-1",
    tenant_id: TENANT_ID,
    donor_id: DONOR_ID,
    amount: 100,
    currency: "USD",
    status: "completed",
    refund_amount: null,
  };

  async function readDonationPage(data: Json) {
    installCaller("donor");
    sessionFrom.mockImplementation((table) => {
      if (table !== "field_policies") {
        throw new Error(`Unexpected donation read ${table}`);
      }

      return { data: [], error: null };
    });
    sessionRpc.mockImplementation(async (name) => {
      if (name !== "donor_own_donations") {
        throw new Error(`Unexpected donation RPC ${name}`);
      }

      return { data, error: null };
    });

    const { GET } =
      await import("../../../../packages/api/src/donations/index");

    return await GET(
      new NextRequest("http://localhost/api/donations", {
        headers: AUTH_HEADERS,
      }),
    );
  }

  it.each([
    { data: null },
    { data: { rows: [donation] } },
    { data: [donation, null] },
    { data: [donation, { ...donation, id: null }] },
    { data: [donation, { ...donation, amount: "100" }] },
    { data: [donation, { ...donation, tenant_id: "other" }] },
  ])(
    "rejects the entire malformed donor donation response %j",
    async ({ data }) => {
      const response = await readDonationPage(data);

      expect(response.status).toBe(500);

      const body: unknown = await response.json();

      expect(body).toHaveProperty("error", "Failed to load donations");
      expect(body).toHaveProperty("requestId", expect.any(String));
      expect(body).not.toHaveProperty("donations");
      expect(getAdminClient).not.toHaveBeenCalled();
    },
  );

  it("returns the donor's complete valid donation page", async () => {
    const response = await readDonationPage([donation]);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      donations: [{ id: "gift-1", tenant_id: TENANT_ID }],
    });
  });

  it("never calls getAdminClient across missionary workspace, follower requests, donor portal, donations, posts, reactions, and profile handlers", async () => {
    sessionFrom.mockImplementation((table: string) => {
      if (table === "field_policies") {
        return { data: [], error: null };
      }

      if (table === "profiles") {
        return {
          data: {
            id: USER_ID,
            user_id: USER_ID,
            email: "u@w2a.test",
            first_name: "Ada",
            last_name: "Lovelace",
            full_name: "Ada Lovelace",
            display_name: "Ada Lovelace",
            phone: null,
            avatar_url: null,
          },
          error: null,
        };
      }

      if (table === "account_links") {
        return {
          data: [{ party_id: PARTY_ID }],
          error: null,
        };
      }

      if (table === "donor_feed_preferences") {
        return { data: null, error: null };
      }

      if (table === "missionaries") {
        return {
          data: { id: WORKER_ID, tenant_id: TENANT_ID },
          error: null,
        };
      }

      if (table === "posts") {
        return { data: [], error: null };
      }

      throw new Error(`Unexpected session read ${table}`);
    });
    sessionRpc.mockImplementation(async (fn: string) => {
      if (fn === "missionary_own_workspace_record") {
        return {
          data: {
            id: WORKER_ID,
            tenant_id: TENANT_ID,
            bio: "Bio",
            mission_field: "Field",
            funding_goal: 100_000,
            current_funding: 50_000,
            tagline: "Tag",
            location: "City",
            phone: null,
            cover_url: null,
            social_links: {},
            timezone: "UTC",
            region: "NA",
            worker_public_name: "Ada",
            worker_public_profile: null,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
          error: null,
        };
      }

      if (fn === "update_missionary_partner") {
        return { data: null, error: null };
      }

      if (fn === "donor_own_record") {
        return {
          data: [
            {
              id: DONOR_ID,
              tenant_id: TENANT_ID,
              missionary_id: WORKER_ID,
              name: "Ada Lovelace",
              email: "u@w2a.test",
              phone: null,
              mobile: null,
              preferred_contact: "email",
              avatar_url: null,
              location: null,
              status: "active",
              giving_preferences: {},
              total_given: 0,
              first_gift_date: null,
              last_gift_date: null,
              last_gift_amount: null,
              gift_count: 0,
              frequency: null,
              joined_date: null,
              receipt_email_frequency: "monthly",
              default_update_frequency: null,
              preferred_language: "en",
              do_not_contact: false,
              do_not_email: false,
              has_active_pledge: false,
              stripe_customer_configured: false,
              address: null,
            },
          ],
          error: null,
        };
      }

      if (fn === "missionary_own_pledge_rows") {
        return { data: [], error: null };
      }

      if (fn === "decide_follower_request") {
        return { data: null, error: null };
      }

      if (fn === "missionary_task_command") {
        return { data: { outcome: "not_found" }, error: null };
      }

      if (fn === "react_to_ministry_update") {
        return { data: { applied: true }, error: null };
      }

      if (fn === "delete_own_ministry_update") {
        return { data: POST_ID, error: null };
      }

      if (fn === "update_own_profile") {
        return {
          data: {
            profile: {
              id: USER_ID,
              email: "u@w2a.test",
              first_name: "Ada",
              last_name: "Lovelace",
              avatar_url: null,
            },
            missionary: null,
          },
          error: null,
        };
      }

      if (fn === "update_donor_portal_profile") {
        return {
          data: {
            tenant_id: TENANT_ID,
            donor_id: DONOR_ID,
            profile_id: USER_ID,
          },
          error: null,
        };
      }

      if (fn === "donor_own_news_opt_out") {
        return { data: false, error: null };
      }

      if (fn === "donor_own_avatar_state") {
        return {
          data: [{ state: "none", asset_id: null }],
          error: null,
        };
      }

      if (fn === "donor_own_donations") {
        return { data: [], error: null };
      }

      if (fn === "donor_own_gift_page") {
        return { data: [], error: null };
      }

      if (fn === "donor_own_lifetime") {
        return {
          data: [{ given_cents: 0, gift_count: 0 }],
          error: null,
        };
      }

      if (fn === "donor_own_refund_entry_count") {
        return { data: 0, error: null };
      }

      if (fn === "donor_own_pledges") {
        return { data: [], error: null };
      }

      if (
        [
          "missionary_supporter_requests",
          "missionary_tenant_directory",
          "missionary_own_legacy_gifts",
          "missionary_partners_with_gifts",
          "missionary_partner_kinds",
          "missionary_removed_update_readers",
          "missionary_posted_gift_history",
          "missionary_supporter_recent_gifts",
          "missionary_supporters",
          "missionary_own_tasks",
          "donor_own_giving_years",
        ].includes(fn)
      ) {
        return { data: [], error: null };
      }

      if (fn === "missionary_task_page") {
        return { data: { tasks: [], next: null }, error: null };
      }

      if (fn === "missionary_supporter_monthly") {
        return { data: NO_MONTHLY_SUPPORT, error: null };
      }

      throw new Error(`Unexpected session RPC ${fn}`);
    });

    installCaller("missionary");

    const followerIndex =
      await import("../../../../packages/api/src/follower-requests/index");

    expect(
      (
        await followerIndex.GET(
          new NextRequest("http://localhost/api/follower-requests", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);

    const followerReq =
      await import("../../../../packages/api/src/follower-requests/request");

    expect(
      (
        await followerReq.DELETE(
          new NextRequest(
            `http://localhost/api/follower-requests/${REQUEST_ID}`,
            { method: "DELETE", headers: AUTH_HEADERS },
          ),
          { params: Promise.resolve({ requestId: REQUEST_ID }) },
        )
      ).status,
    ).toBe(404);

    const missionariesIndex =
      await import("../../../../packages/api/src/missionaries/index");

    expect(
      (
        await missionariesIndex.GET(
          new NextRequest("http://localhost/api/missionaries", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);

    const missionaryMetrics =
      await import("../../../../packages/api/src/missionaries/metrics");

    expect(
      (
        await missionaryMetrics.GET(
          new NextRequest(
            `http://localhost/api/missionaries/${WORKER_ID}/metrics`,
            { headers: AUTH_HEADERS },
          ),
          { params: Promise.resolve({ id: WORKER_ID }) },
        )
      ).status,
    ).toBe(200);

    const missionaryPortalIndex =
      await import("../../../../packages/api/src/missionary-portal/index");

    expect(
      (
        await missionaryPortalIndex.GET(
          new NextRequest("http://localhost/api/missionary", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);

    const missionaryPortalDonors =
      await import("../../../../packages/api/src/missionary-portal/donors");

    expect(
      (
        await missionaryPortalDonors.GET(
          new NextRequest("http://localhost/api/missionary/donors", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);

    const missionaryPortalDonor =
      await import("../../../../packages/api/src/missionary-portal/donor");

    expect(
      (
        await missionaryPortalDonor.PATCH(
          new NextRequest(
            `http://localhost/api/missionary/donors/${DONOR_ID}`,
            {
              method: "PATCH",
              headers: JSON_AUTH_HEADERS,
              body: JSON.stringify({ location: "Paris" }),
            },
          ),
          { params: Promise.resolve({ donorId: DONOR_ID }) },
        )
      ).status,
    ).toBe(404);

    const missionaryPortalTasks =
      await import("../../../../packages/api/src/missionary-portal/tasks");

    expect(
      (
        await missionaryPortalTasks.GET(
          new NextRequest("http://localhost/api/missionary/tasks", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);

    const missionaryPortalTask =
      await import("../../../../packages/api/src/missionary-portal/task");

    expect(
      (
        await missionaryPortalTask.DELETE(
          new NextRequest(`http://localhost/api/missionary/tasks/${TASK_ID}`, {
            method: "DELETE",
            headers: {
              ...AUTH_HEADERS,
              "content-type": "application/json",
              "idempotency-key": TASK_ID,
            },
            body: JSON.stringify({ expectedVersion: 1 }),
          }),
          { params: Promise.resolve({ taskId: TASK_ID }) },
        )
      ).status,
    ).toBe(404);

    const postsIndex = await import("../../../../packages/api/src/posts/index");
    expect(
      (
        await postsIndex.GET(
          new NextRequest("http://localhost/api/posts", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);

    const postsPost = await import("../../../../packages/api/src/posts/post");
    expect(
      (
        await postsPost.DELETE(
          new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
            method: "DELETE",
            headers: AUTH_HEADERS,
          }),
          { params: Promise.resolve({ postId: POST_ID }) },
        )
      ).status,
    ).toBe(200);

    const postsLike = await import("../../../../packages/api/src/posts/like");
    expect(
      (
        await postsLike.POST(
          new NextRequest(`http://localhost/api/posts/${POST_ID}/like`, {
            method: "POST",
            headers: AUTH_HEADERS,
          }),
          { params: Promise.resolve({ postId: POST_ID }) },
        )
      ).status,
    ).toBe(200);

    installCaller("donor");

    const donorPortalIndex =
      await import("../../../../packages/api/src/donor-portal/index");

    expect(
      (
        await donorPortalIndex.GET(
          new NextRequest("http://localhost/api/donor", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await donorPortalIndex.PATCH(
          new NextRequest("http://localhost/api/donor", {
            method: "PATCH",
            headers: JSON_AUTH_HEADERS,
            body: JSON.stringify({ firstName: "Grace" }),
          }),
        )
      ).status,
    ).toBe(200);

    const donationsIndex =
      await import("../../../../packages/api/src/donations/index");

    expect(
      (
        await donationsIndex.GET(
          new NextRequest("http://localhost/api/donations", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);

    const profileIndex =
      await import("../../../../packages/api/src/profile/index");

    expect(
      (
        await profileIndex.GET(
          new NextRequest("http://localhost/api/profile", {
            headers: AUTH_HEADERS,
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await profileIndex.PATCH(
          new NextRequest("http://localhost/api/profile", {
            method: "PATCH",
            headers: JSON_AUTH_HEADERS,
            body: JSON.stringify({ firstName: "Grace" }),
          }),
        )
      ).status,
    ).toBe(200);

    expect(getAdminClient).not.toHaveBeenCalled();
    expect(workAsyncStorage.getStore()?.pendingRevalidatedTags).toContainEqual(
      expect.objectContaining({ tag: `post:${POST_ID}` }),
    );
  });

  it("closes #2733 metrics fallback: permission error refuses with 403 instead of returning 200 { limited: true }", async () => {
    installCaller("staff");
    sessionFrom.mockImplementation((table: string) => {
      if (table === "missionaries") {
        return {
          data: { id: WORKER_ID, tenant_id: TENANT_ID },
          error: null,
        };
      }

      throw new Error(`Unexpected metrics read ${table}`);
    });
    sessionRpc.mockImplementation(async (name) => {
      if (name !== "staff_worker_legacy_gifts") {
        throw new Error(`Unexpected metrics RPC ${name}`);
      }

      return {
        data: null,
        error: { code: "42501", message: "Forbidden: staff only" },
      };
    });

    const { GET } =
      await import("../../../../packages/api/src/missionaries/metrics");

    const response = await GET(
      new NextRequest(
        `http://localhost/api/missionaries/${WORKER_ID}/metrics`,
        { headers: AUTH_HEADERS },
      ),
      { params: Promise.resolve({ id: WORKER_ID }) },
    );

    expect(response.status).toBe(403);

    const body = z
      .object({ limited: z.unknown().optional() })
      .parse(await response.json());

    expect(body.limited).toBeUndefined();
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it("refuses non-donor and revoked-donor GET /api/donor/feed-preferences instead of returning 200 default preferences", async () => {
    const { GET } =
      await import("../../../../packages/api/src/feed-preferences/index");

    installCaller("missionary");

    const nonDonorRes = await GET(
      new Request("http://localhost/api/donor/feed-preferences", {
        headers: AUTH_HEADERS,
      }),
    );

    assert.isDefined(nonDonorRes);
    expect(nonDonorRes.status).toBe(403);

    installCaller("donor");
    sessionRpc.mockImplementation(async (name) => {
      if (name !== "donor_own_feed_context") {
        throw new Error(`Unexpected preference RPC ${name}`);
      }

      return {
        data: null,
        error: { code: "42501", message: "active donor assignment required" },
      };
    });

    const revokedRes = await GET(
      new Request("http://localhost/api/donor/feed-preferences", {
        headers: AUTH_HEADERS,
      }),
    );

    assert.isDefined(revokedRes);
    expect(revokedRes.status).toBe(403);
  });

  it("propagates permission errors in reaction routes as 403 rather than masking them as 404", async () => {
    installCaller("donor");
    sessionRpc.mockImplementation(async (name) => {
      if (name !== "react_to_ministry_update") {
        throw new Error(`Unexpected reaction RPC ${name}`);
      }

      return {
        data: null,
        error: {
          code: "42501",
          message: "react_to_ministry_update: active assignment required",
        },
      };
    });
    const { POST } = await import("../../../../packages/api/src/posts/like");

    const response = await POST(
      new NextRequest(`http://localhost/api/posts/${POST_ID}/like`, {
        method: "POST",
        headers: AUTH_HEADERS,
      }),
      { params: Promise.resolve({ postId: POST_ID }) },
    );

    expect(response.status).toBe(403);
    expect(getAdminClient).not.toHaveBeenCalled();
  });
});
