import { isString } from "../helpers/workflow-values";
import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { resetFrontConfigLogForTests } from "../../../packages/auth/front";

const USER = "00000000-0000-4000-8000-0000000000d1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const NAME_GEN = "x-asym-name-generation";
const CLAIM = "x-asym-scope-generation";

let nextId = 0xa_00;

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
    updated_at: "2026-11-26T09:00:00.000000+00:00",
  };
}

const P_DEV_A = row(TA, "staff", "development");
const P_FIN_A = row(TA, "staff", "finance");
const P_DEV_B = row(TB, "staff", "development");
const P_MISS_A = row(TA, "missionary");
const P_MISS_B = row(TB, "missionary");
const P = [P_DEV_A, P_FIN_A, P_DEV_B, P_MISS_A, P_MISS_B];

type Answer = { data: unknown; error: unknown };

const network = vi.hoisted(() => {
  const reached: string[] = [];

  const fetchSpy = vi.fn(async (input: unknown) => {
    reached.push(String(input));
    throw new Error("a test reached the network");
  });

  vi.stubGlobal("fetch", fetchSpy);

  return { reached, fetchSpy };
});

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: [] as unknown[],
  sessionReads: 0,
  rowReads: 0,
  writes: [] as string[],
  lookups: [] as string[],
  answer: (() => ({ data: [], error: null })) as (host: string) => {
    data: unknown;
    error: unknown;
  },
}));

function sessionClient() {
  return {
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        return {
          data: { user: state.userId ? { id: state.userId } : null },
          error: null,
        };
      },
    },
    from: (table: string) => {
      if (table !== "profiles") {
        throw new Error(table);
      }

      return {
        select: () => ({
          eq: () => ({
            single: async () => ({ data: { id: "profile-p" }, error: null }),
          }),
        }),
      };
    },
    rpc: async (fn: string) => {
      if (fn !== "current_user_assignments") {
        throw new Error(fn);
      }

      state.rowReads += 1;

      return { data: state.rows, error: null };
    },
  };
}

function chain() {
  return new Proxy(() => undefined, {
    get(_target, key) {
      if (key === "then") {
        return (resolve: (value: unknown) => void) =>
          resolve({ data: [], error: null, count: 0 });
      }

      return (..._args: unknown[]) => {
        if (
          isString(key) &&
          ["insert", "update", "upsert", "delete"].includes(key)
        ) {
          state.writes.push(key);
        }

        return chain();
      };
    },
  });
}

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => sessionClient(),
  parseCookieHeader: () => [],
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (fn: string, args: { p_host: string }) => {
      if (fn !== "resolve_verified_host") {
        throw new Error(fn);
      }

      state.lookups.push(args.p_host);
      const answer = state.answer(args.p_host);

      return { abortSignal: () => Promise.resolve(answer) };
    },
  }),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], get: () => undefined }),
  headers: async () => new Headers(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: chain(), error: null }),
}));

vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), updateTag: vi.fn() }));

const adminModule = await import("../../../apps/admin/proxy");
const missionaryModule = await import("../../../apps/missionary/proxy");

function home(
  tenantId: string,
  generation: number,
  overrides: Partial<{
    tenant_id: string;
    site_id: string | null;
    generation: number;
    surfaces: string[];
    state: string;
    is_home: boolean;
  }> = {},
): Answer {
  return {
    data: [
      {
        tenant_id: tenantId,
        site_id: null,
        generation,
        surfaces: ["website", "donor_account", "staff", "missionary"],
        state: "active",
        is_home: true,
        ...overrides,
      },
    ],
    error: null,
  };
}

const ADMIN_INTERNAL = "http://localhost:25361";
const MISSIONARY_INTERNAL = "http://localhost:25362";

type App = "admin" | "missionary";

let keys: Record<App, string>;

function freshKey() {
  return randomBytes(32).toString("hex").slice(0, 32);
}

function internalOf(app: App) {
  return app === "admin" ? ADMIN_INTERNAL : MISSIONARY_INTERNAL;
}

function proxyOf(app: App) {
  return app === "admin" ? adminModule.proxy : missionaryModule.proxy;
}

function selectApp(app: App) {
  vi.stubEnv("CORE_APP_BASE_PATH", `/${app}`);
  vi.stubEnv("FRONT_STAMP_KEY", keys[app]);
}

function forwarded(response: Response, name: string) {
  return response.headers.get(`x-middleware-request-${name}`);
}

beforeEach(() => {
  stubSupabasePublicEnv();
  resetFrontConfigLogForTests();
  keys = { admin: freshKey(), missionary: freshKey() };
  state.userId = USER;
  state.rows = P;
  state.sessionReads = 0;
  state.rowReads = 0;
  state.writes = [];
  state.lookups = [];
  state.answer = () => home(TA, 7);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
  selectApp("admin");
  vi.stubGlobal("fetch", network.fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
  expect(network.reached.splice(0)).toEqual([]);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const CLIENT = { [NAME_GEN]: "6", [CLAIM]: "6" };

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)(
  "off (switch %s): the proxies set no generation",
  (_label, value) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "");
    });

    it.each(["admin", "missionary"] as const)(
      "%s: no lookup, no trusted generation, and a client's copy of it is removed",
      async (app) => {
        state.userId = null;

        for (const path of ["/login", "/api/x"]) {
          const request = new NextRequest(`${internalOf(app)}${path}`, {
            headers: CLIENT,
          });

          const response = await proxyOf(app)(request);
          expect(forwarded(response, NAME_GEN), path).toBeNull();
          expect(forwarded(response, CLAIM), path).toBe(
            path === "/api/x" ? "6" : null,
          );
        }

        expect(state.lookups).toEqual([]);
      },
    );

    it.each([
      ["admin", "/mc"],
      ["missionary", "/ministry-updates"],
    ] as const)(
      "%s %s: the proxy answers no configuration redirect (guard)",
      async (app, path) => {
        state.userId = null;

        const response = await proxyOf(app)(
          new NextRequest(`${internalOf(app)}${path}`),
        );

        expect(response.status).not.toBe(308);
        expect(response.headers.get("location") ?? "").not.toMatch(/\/feed$/);
        expect(
          new URL(response.headers.get("location") ?? "http://x/").pathname,
        ).not.toBe("/");
      },
    );
  },
);
