import { z } from "zod";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { AuthSessionMissingError, createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import { createE2EAuthCookieValue } from "@asym/auth/e2e-auth";
import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "@asym/auth/web-studio";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const SECRET = "unit-test-strategy-name-secret";
const USER = "00000000-0000-4000-8000-0000000000c1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const NAME = "x-asym-name-tenant";

let nextId = 0x9_00;

function row(tenant: string, role: "staff" | "missionary" = "staff") {
  nextId += 1;

  return {
    id: `00000000-0000-4000-8000-${nextId.toString(16).padStart(12, "0")}`,
    user_id: USER,
    tenant_id: tenant,
    role,
    staff_role: role === "staff" ? "development" : null,
    is_tenant_admin: false,
    updated_at: "2026-11-25T09:00:00.000000+00:00",
  };
}

let createSupabaseAuthStrategy: typeof import("../../../apps/admin/src/cms/auth/supabase-strategy").createSupabaseAuthStrategy;

let readWebStudioRefusal: typeof import("../../../apps/admin/src/cms/auth/web-studio-refusal").readWebStudioRefusal;

beforeAll(async () => {
  ({ createSupabaseAuthStrategy } =
    await import("../../../apps/admin/src/cms/auth/supabase-strategy"));
  ({ readWebStudioRefusal } =
    await import("../../../apps/admin/src/cms/auth/web-studio-refusal"));
});

function fakes(rows: ReturnType<typeof row>[], signedIn = true) {
  const client = createClient<Database>(
    "https://example.supabase.co",
    "anon-key",
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: async (input) => {
          const url = new URL(input instanceof Request ? input.url : input);

          if (url.pathname !== "/rest/v1/rpc/current_user_assignments") {
            throw new Error(url.pathname);
          }

          return Response.json(rows);
        },
      },
    },
  );

  vi.spyOn(client.auth, "getUser").mockResolvedValue(
    signedIn
      ? {
          data: {
            user: {
              id: USER,
              email: "s@example.org",
              aud: "authenticated",
              created_at: "2026-11-18T00:00:00Z",
              app_metadata: {},
              user_metadata: {},
            },
          },
          error: null,
        }
      : { data: { user: null }, error: new AuthSessionMissingError() },
  );
  const payload = new BasePayload();
  vi.spyOn(payload, "find").mockResolvedValue({
    docs: [],
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: 0,
    totalPages: 1,
  });
  vi.spyOn(payload, "create").mockImplementation(async ({ data }) => ({
    id: 5,
    ...data,
  }));
  vi.spyOn(payload, "update").mockImplementation(async ({ id, data }) => ({
    id,
    ...data,
  }));

  const strategy = createSupabaseAuthStrategy({
    readWebsites: async () => [],
    createSupabaseClient: vi.fn(() => client),
  });

  return { strategy, payload };
}

async function studioCookie(tenantId: string, assignmentId: string) {
  return `${WEB_STUDIO_TENANT_COOKIE}=${await signWebStudioSelection({ tenantId, assignmentId }, SECRET)}`;
}

async function req(payload: BasePayload, method: string) {
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  return await createPayloadRequest({ payload, req: { method } });
}

const P_DEV_A = row(TA);
const P_DEV_B = row(TB);
const P = [P_DEV_A, P_DEV_B];

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function bypassCookie() {
  vi.stubEnv("E2E_AUTH_BYPASS", "true");
  vi.stubEnv("E2E_AUTH_SECRET", "cms-strategy-name-secret");
  vi.stubEnv("E2E_AUTH_ALLOWED_SUPABASE_REFS", "example");

  const memberships = [P_DEV_A, P_DEV_B].map((assignment) => ({
    id: assignment.id,
    tenantId: assignment.tenant_id,
    role: "staff" as const,
    staffRole: "development" as const,
    isTenantAdmin: false,
  }));

  return `asym_e2e_auth_admin=${await createE2EAuthCookieValue({
    userId: USER,
    role: "staff",
    tenantId: TA,
    memberships,
  })}`;
}

describe("on: Payload's strategy reads the name from its own headers", () => {
  it("refuses a REST read and a write with a cookie for B on name A (no_selection)", async () => {
    const { strategy, payload } = fakes(P);

    for (const method of ["GET", "POST"]) {
      const request = await req(payload, method);

      const { user } = await strategy.authenticate({
        headers: new Headers({
          cookie: `sb=1; ${await studioCookie(TB, P_DEV_B.id)}`,
          [NAME]: TA,
          "x-asym-tenant": TB,
          "x-asym-assignment": P_DEV_B.id,
        }),
        payload,
        req: request,
      });

      expect(user, method).toBeNull();
      expect(readWebStudioRefusal(request), method).toBe("no_selection");
    }
  });

  it("narrows an absent cookie to the name: P resolves in B on name B (D-18, N2 part 2d: a valid name comes with its generation, which the strategy now requires)", async () => {
    const { strategy, payload } = fakes(P);

    const { user } = await strategy.authenticate({
      headers: new Headers({
        cookie: "sb=1",
        [NAME]: TB,
        "x-asym-name-generation": "7",
      }),
      payload,
    });

    expect(user).toMatchObject({ tenantId: TB });
  });

  it.each([
    ["absent", {}],
    ["invalid", { [NAME]: "not-a-uuid" }],
  ] as const)(
    "fails closed when the name is %s: no_selection",
    async (_l, headers) => {
      const { strategy, payload } = fakes([P_DEV_A]);
      const request = await req(payload, "GET");

      const { user } = await strategy.authenticate({
        headers: new Headers({
          cookie: `sb=1; ${await studioCookie(TA, P_DEV_A.id)}`,
          ...headers,
        }),
        payload,
        req: request,
      });

      expect(user).toBeNull();
      expect(readWebStudioRefusal(request)).toBe("no_selection");
    },
  );

  it("answers no_selection on name B for a person whose rows there are suspended or revoked", async () => {
    const { strategy, payload } = fakes([P_DEV_A]);
    const request = await req(payload, "GET");

    const { user } = await strategy.authenticate({
      headers: new Headers({ cookie: "sb=1", [NAME]: TB }),
      payload,
      req: request,
    });

    expect(user).toBeNull();
    expect(readWebStudioRefusal(request)).toBe("no_selection");
  });

  it("refuses the E2E bypass identity's cookie for B on name A too", async () => {
    const e2e = await bypassCookie();
    const { strategy, payload } = fakes([], false);
    const request = await req(payload, "GET");

    const { user } = await strategy.authenticate({
      headers: new Headers({
        cookie: `${e2e}; ${await studioCookie(TB, P_DEV_B.id)}`,
        host: "localhost:3030",
        [NAME]: TA,
      }),
      payload,
      req: request,
    });

    expect(user).toBeNull();
    expect(readWebStudioRefusal(request)).toBe("no_selection");
  });

  it.each([
    ["absent", {}],
    ["invalid", { [NAME]: "not-a-uuid" }],
  ] as const)(
    "refuses the E2E bypass identity when the name is %s (no_selection), and admits it on name A (D-18, N2 part 2d: with the name's generation)",
    async (_l, headers) => {
      const e2e = await bypassCookie();
      const cookie = `${e2e}; ${await studioCookie(TA, P_DEV_A.id)}`;
      const { strategy, payload } = fakes([], false);
      const request = await req(payload, "GET");

      const refusedUser = await strategy.authenticate({
        headers: new Headers({ cookie, host: "localhost:3030", ...headers }),
        payload,
        req: request,
      });

      expect(refusedUser.user).toBeNull();
      expect(readWebStudioRefusal(request)).toBe("no_selection");

      const admitted = await strategy.authenticate({
        headers: new Headers({
          cookie,
          host: "localhost:3030",
          [NAME]: TA,
          "x-asym-name-generation": "7",
        }),
        payload,
      });

      expect(admitted.user).toMatchObject({ tenantId: TA });
    },
  );
});

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)(
  "off (switch %s): the name header changes nothing",
  (_label, value) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "");
    });

    it("resolves the cookie's row as without the header", async () => {
      const { strategy, payload } = fakes(P);
      const cookie = `sb=1; ${await studioCookie(TB, P_DEV_B.id)}`;

      const without = await strategy.authenticate({
        headers: new Headers({ cookie }),
        payload,
      });

      const withName = await strategy.authenticate({
        headers: new Headers({ cookie, [NAME]: TA }),
        payload,
      });

      expect(withName.user).toMatchObject({ tenantId: TB });
      const actor = z.object({ tenantId: z.string() });

      expect(actor.parse(withName.user).tenantId).toBe(
        actor.parse(without.user).tenantId,
      );
    });
  },
);
