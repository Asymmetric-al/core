import { randomBytes } from "node:crypto";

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

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { resetFrontConfigLogForTests } from "../../../packages/auth/front";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const NAME = "x-asym-name-tenant";
const PAYLOAD_SECRET = "unit-test-name-admission-secret";

let nextId = 0x5_00;

function row(
  tenant: string,
  role: "donor" | "missionary" | "staff",
  staffRole: string | null = null,
) {
  nextId += 1;

  return {
    id: `00000000-0000-4000-8000-${nextId.toString(16).padStart(12, "0")}`,
    user_id: USER,
    tenant_id: tenant,
    role,
    staff_role: staffRole,
    is_tenant_admin: false,
    updated_at: "2026-11-25T09:00:00.000000+00:00",
  };
}

const P_DEV_A = row(TA, "staff", "development");
const P_FIN_A = row(TA, "staff", "finance");
const P_DEV_B = row(TB, "staff", "development");
const P_MISS_A = row(TA, "missionary");
const P_MISS_B = row(TB, "missionary");
const P = [P_DEV_A, P_FIN_A, P_DEV_B, P_MISS_A, P_MISS_B];

type Answer = { data: unknown; error: unknown };

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: [] as unknown[],
  refreshCookie: false,
  sessionReads: 0,
  lookups: [] as string[],
  lookupClients: 0,
  offMode: false,
  answer: (() => ({ data: [], error: null })) as (
    host: string,
    n: number,
  ) => { data: unknown; error: unknown },
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The switch-off control compares refreshed cookies with and without a supplied name header for both staff and missionary requests.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        setAll: (
          cookies: { name: string; value: string }[],
          headers: Record<string, string>,
        ) => void;
      };
    },
  ) => ({
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        if (state.refreshCookie) {
          options.cookies.setAll([{ name: "sb-refreshed", value: "fresh" }], {
            "Cache-Control": "private, no-store",
          });
        }

        return { data: { user: state.userId ? { id: state.userId } : null } };
      },
    },
    rpc: async (fn: string) => {
      if (fn !== "current_user_assignments") {
        throw new Error(fn);
      }

      return { data: state.rows, error: null };
    },
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Switch-off behavior forbids constructing the name lookup client at all, including a client that never sends an RPC.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    if (state.offMode) {
      throw new Error("no lookup client when the switch is off");
    }

    state.lookupClients += 1;

    return {
      rpc: (fn: string, args: { p_host: string }) => {
        if (fn !== "resolve_verified_host") {
          throw new Error(fn);
        }

        state.lookups.push(args.p_host);
        const answer = state.answer(args.p_host, state.lookups.length);

        return { abortSignal: () => Promise.resolve(answer) };
      },
    };
  },
}));

const adminModule = await import("../../../apps/admin/proxy");
const missionaryModule = await import("../../../apps/missionary/proxy");

function home(tenantId: string): Answer {
  return {
    data: [
      {
        tenant_id: tenantId,
        site_id: null,
        generation: 3,
        surfaces: ["website", "donor_account", "staff", "missionary"],
        state: "active",
        is_home: true,
      },
    ],
    error: null,
  };
}

const ADMIN_INTERNAL = "http://localhost:25061";
const MISSIONARY_INTERNAL = "http://localhost:25062";

let adminKey: string;

function freshKey() {
  return randomBytes(32).toString("hex").slice(0, 32);
}

function forwarded(response: Response, name: string) {
  return response.headers.get(`x-middleware-request-${name}`);
}

beforeEach(() => {
  stubSupabasePublicEnv();
  resetFrontConfigLogForTests();
  adminKey = freshKey();
  state.userId = USER;
  state.rows = P;
  state.refreshCookie = true;
  state.sessionReads = 0;
  state.lookups = [];
  state.lookupClients = 0;
  state.offMode = false;
  state.answer = () => home(TA);
  vi.stubEnv("PAYLOAD_SECRET", PAYLOAD_SECRET);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  vi.stubEnv("FRONT_STAMP_KEY", adminKey);
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)("off (switch %s): today's behavior, no lookup", (_label, value) => {
  beforeEach(() => {
    state.offMode = true;

    if (value === undefined) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
    } else {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
    }

    vi.stubEnv("CORE_APP_BASE_PATH", "");
  });

  function plain(path: string, headers: Record<string, string> = {}) {
    return adminModule.proxy(
      new NextRequest(`${ADMIN_INTERNAL}${path}`, { headers }),
    );
  }

  it("makes no lookup client and answers a page as without the header", async () => {
    const withName = await plain(`/${TA}~finance/donors`, { [NAME]: TB });
    const without = await plain(`/${TA}~finance/donors`);
    expect(withName.status).toBe(without.status);
    expect(withName.headers.get("x-middleware-rewrite")).toBe(
      without.headers.get("x-middleware-rewrite"),
    );
    expect(forwarded(withName, "x-asym-tenant")).toBe(TA);
    expect(forwarded(withName, NAME)).toBeNull();
    expect(without.headers.get("set-cookie")).toContain("sb-refreshed=fresh");
    expect(withName.headers.get("set-cookie")).toBe(
      without.headers.get("set-cookie"),
    );
    expect(state.lookupClients).toBe(0);
  });

  it("forwards no name header on /api or /web-studio/api, where x-asym-tenant and x-asym-assignment still are", async () => {
    for (const path of ["/api/admin/funds", "/web-studio/api/pages"]) {
      const response = await plain(path, {
        [NAME]: TB,
        "x-asym-tenant": TA,
        "x-asym-assignment": P_DEV_A.id,
      });

      expect(forwarded(response, NAME), path).toBeNull();
      expect(forwarded(response, "x-asym-tenant"), path).toBe(TA);
      expect(forwarded(response, "x-asym-assignment"), path).toBe(P_DEV_A.id);
    }

    expect(state.lookupClients).toBe(0);
  });

  it("the missionary workspace lands as without the header", async () => {
    const without = await missionaryModule.proxy(
      new NextRequest(`${MISSIONARY_INTERNAL}/`),
    );

    const response = await missionaryModule.proxy(
      new NextRequest(`${MISSIONARY_INTERNAL}/`, { headers: { [NAME]: TB } }),
    );

    expect(response.headers.get("location")).toBe(
      without.headers.get("location"),
    );
    expect(without.headers.get("set-cookie")).toContain("sb-refreshed=fresh");
    expect(response.headers.get("set-cookie")).toBe(
      without.headers.get("set-cookie"),
    );
    expect(response.status).toBe(307);
    const redirect = response.headers.get("location");
    assert.isNotNull(redirect);
    expect(new URL(redirect).pathname).toBe("/choose-organization");
    expect(state.lookupClients).toBe(0);
  });
});
