import type { Database } from "@asym/database/types";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getAuthContext } from "@asym/auth/context";
import type { AuthContext } from "../../../../packages/auth/context";

/**
 * Council on the joined release, JB1: the resolver's refusal of the tenant or
 * assignment a page proposed is one signal, the `x-asym-scope-refused`
 * response header, which the browser's own-API wrapper tells from any other
 * 401 or 403. The routes that answer an unauthenticated caller by hand,
 * rather than through the shared error response, carry it too; a 401 for any
 * other reason does not. The status and body stay as they were.
 */

const transport = vi.fn<typeof fetch>();

const clientAccess = vi.hoisted(() => vi.fn());

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "refusal-forbidden");
});

afterAll(() => vi.unstubAllEnvs());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Catch service-client construction on refusal. Fetch cannot detect access that stops before a query is sent.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (...args: Parameters<typeof sdk.createClient<Database>>) => {
      if (args[1] === "refusal-forbidden") {
        clientAccess();
        throw new Error("Unexpected service-role client");
      }

      return sdk.createClient<Database>(...args);
    },
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The refusal cases must reject even a property read on a session client before it sends any request. A transport alone cannot observe access that stops before I/O.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          clientAccess(String(key));
          throw new Error(`session client used: ${String(key)}`);
        },
      },
    ),
}));

const USER = "00000000-0000-4000-9000-0000000000c1";

/** A signed-in person whose page proposed a row the resolver refused. */
const REFUSED: AuthContext = {
  isAuthenticated: false,
  userId: USER,
  email: null,
  tenantId: null,
  role: null,
  memberships: [],
  assignment: null,
  assignmentDenial: "not_owned_or_inactive",
  scopeRefused: true,
  profileId: "00000000-0000-4000-8000-0000000000c9",
};

/** The same person, refused for a reason that is not the page's scope. */
const OTHERWISE: AuthContext = {
  ...REFUSED,
  assignmentDenial: "ambiguous",
  scopeRefused: false,
};

let proposed: boolean;

function request(
  path: string,
  init: ConstructorParameters<typeof NextRequest>[1] = {},
) {
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer fixture");
  headers.set("x-asym-role-class", "staff");

  if (proposed) {
    headers.set("x-asym-assignment", "00000000-0000-4000-8000-0000000000ff");
  }

  return new NextRequest(`http://localhost${path}`, { ...init, headers });
}

type Answer = () => Promise<Response>;

const answers: [string, Answer][] = [
  [
    "Member Care's gate",
    async () => {
      const { GET } =
        await import("../../../../packages/api/src/admin/member-care/dashboard");

      return await GET(request("/api/admin/member-care/dashboard"));
    },
  ],
  [
    "the Support Hub's gate",
    async () => {
      const { requireSupportHubAccess } =
        await import("../../../../packages/api/src/admin/support-hub/route-helpers");

      const result = await requireSupportHubAccess(
        request("/api/admin/support-hub/tickets"),
      );

      if (result.ok) {
        throw new Error("expected a refusal");
      }

      return result.response;
    },
  ],
  [
    "the CRM gate, through the shared error response",
    async () => {
      const { requireCrmAccess } =
        await import("../../../../packages/api/src/crm/auth/access");

      const { toErrorResponse } =
        await import("../../../../packages/api/src/shared/http-errors");

      try {
        requireCrmAccess(await getAuthContext(request("/api/crm")), {
          action: "crm.record.read",
          resourceType: "record",
        });
      } catch (error) {
        return toErrorResponse(error);
      }

      throw new Error("expected a refusal");
    },
  ],
  [
    "the post like reaction route",
    async () => {
      const { POST } = await import("../../../../packages/api/src/posts/like");

      return await POST(
        request("/api/posts/11111111-2222-4333-8444-555555555555/like", {
          method: "POST",
        }),
        {
          params: Promise.resolve({
            postId: "11111111-2222-4333-8444-555555555555",
          }),
        },
      );
    },
  ],
  [
    "the missionary metrics route",
    async () => {
      const { GET } =
        await import("../../../../packages/api/src/missionaries/metrics");

      return await GET(request("/api/missionaries/m-1/metrics"), {
        params: Promise.resolve({ id: "m-1" }),
      });
    },
  ],
  [
    "the post edit route",
    async () => {
      const { PATCH } = await import("../../../../packages/api/src/posts/post");

      return await PATCH(
        request("/api/posts/11111111-2222-4333-8444-555555555555", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "<p>text</p>" }),
        }),
        {
          params: Promise.resolve({
            postId: "11111111-2222-4333-8444-555555555555",
          }),
        },
      );
    },
  ],
  // Check of the fix lists, JR8: the comments route tested only for a user
  // id, so a refused scope went on with none, and the donor's feed
  // preferences answered it as a 403 "Tenant context required"; neither
  // marked it.
  [
    "the post comments route",
    async () => {
      const { GET } =
        await import("../../../../packages/api/src/posts/comments");

      return await GET(
        request("/api/posts/11111111-2222-4333-8444-555555555555/comments"),
        {
          params: Promise.resolve({
            postId: "11111111-2222-4333-8444-555555555555",
          }),
        },
      );
    },
  ],
  [
    "the donor's feed preferences, read",
    async () => {
      const { GET } =
        await import("../../../../packages/api/src/feed-preferences");

      const response = await GET(request("/api/donor/feed-preferences"));
      assert.isDefined(response);

      return response;
    },
  ],
  // JR8's sweep: three routes threw the shared refusal from their guard and
  // then answered every error by hand as a 500 with no mark.
  [
    "the admin post read",
    async () => {
      const { GET } =
        await import("../../../../packages/api/src/admin/posts/post");

      return await GET(request("/api/admin/posts/p-1"), {
        params: Promise.resolve({ postId: "p-1" }),
      });
    },
  ],
  [
    "the admin comment edit",
    async () => {
      const { PATCH } =
        await import("../../../../packages/api/src/admin/comments/comment");

      return await PATCH(
        request("/api/admin/comments/c-1", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "text" }),
        }),
        { params: Promise.resolve({ commentId: "c-1" }) },
      );
    },
  ],
  [
    "the follower request answer",
    async () => {
      const { PATCH } =
        await import("../../../../packages/api/src/follower-requests/request");

      return await PATCH(
        request("/api/follower-requests/r-1", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: "approved" }),
        }),
        { params: Promise.resolve({ requestId: "r-1" }) },
      );
    },
  ],
  [
    "the donor's feed preferences, saved",
    async () => {
      const { POST } =
        await import("../../../../packages/api/src/feed-preferences");

      const response = await POST(
        request("/api/donor/feed-preferences", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ followOrg: true }),
        }),
      );

      assert.isDefined(response);

      return response;
    },
  ],
];

beforeEach(() => {
  transport.mockImplementation(async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);
    const { pathname, searchParams } = url;

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      call.headers.get("authorization") !== "Bearer fixture"
    ) {
      throw new Error(`Unexpected refusal client ${url}`);
    }

    if (call.method === "GET" && pathname === "/auth/v1/user" && !url.search) {
      return Response.json({ id: USER, email: null });
    }

    if (
      call.method === "GET" &&
      pathname === "/rest/v1/profiles" &&
      searchParams.size === 2 &&
      searchParams.get("select") === "id" &&
      searchParams.get("user_id") === `eq.${USER}`
    ) {
      return Response.json({ id: REFUSED.profileId });
    }

    if (
      call.method === "POST" &&
      pathname === "/rest/v1/rpc/current_user_assignments" &&
      !url.search
    ) {
      const membership = {
        user_id: USER,
        tenant_id: "00000000-0000-4000-8000-000000000001",
        role: "staff",
        staff_role: "development",
        is_tenant_admin: false,
        updated_at: "1",
      };

      return Response.json([
        { ...membership, id: "00000000-0000-4000-8000-000000000001" },
        {
          ...membership,
          id: "00000000-0000-4000-8000-000000000002",
          staff_role: "finance",
        },
      ]);
    }

    throw new Error(`Unexpected request after refusal ${url}`);
  });
  vi.stubGlobal("fetch", transport);
});

describe("a refused scope, answered by hand", () => {
  it.each(answers)(
    "%s marks it with x-asym-scope-refused, at 401 Unauthorized as before",
    async (_route, answer) => {
      proposed = true;
      await expect(getAuthContext(request("/api/crm"))).resolves.toMatchObject(
        REFUSED,
      );

      const response = await answer();

      expect(response.status).toBe(401);
      expect(response.headers.get("x-asym-scope-refused")).toBe(
        "not_owned_or_inactive",
      );
      await expect(response.json()).resolves.toMatchObject({
        error: "Unauthorized",
      });
    },
  );

  it.each(answers)(
    "%s leaves any other 401 unmarked",
    async (_route, answer) => {
      proposed = false;
      await expect(getAuthContext(request("/api/crm"))).resolves.toMatchObject(
        OTHERWISE,
      );

      const response = await answer();

      expect(response.status).toBe(401);
      expect(response.headers.has("x-asym-scope-refused")).toBe(false);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (clientAccess.mock.calls.length) {
    throw new Error("Unexpected client access during refusal");
  }

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
