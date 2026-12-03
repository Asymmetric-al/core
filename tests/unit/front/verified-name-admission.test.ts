import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  resetFrontConfigLogForTests,
  signFrontStamp,
} from "../../../packages/auth/front";
import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../packages/auth/web-studio";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const NAME = "x-asym-name-tenant";
const PAYLOAD_SECRET = "unit-test-name-admission-secret";

let nextId = 0x500;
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

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        setAll: (
          cookies: Array<{ name: string; value: string }>,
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
      if (fn !== "current_user_assignments") throw new Error(fn);
      return { data: state.rows, error: null };
    },
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    if (state.offMode)
      throw new Error("no lookup client when the switch is off");
    state.lookupClients += 1;
    return {
      rpc: (fn: string, args: { p_host: string }) => {
        if (fn !== "resolve_verified_host") throw new Error(fn);
        state.lookups.push(args.p_host);
        const answer = state.answer(args.p_host, state.lookups.length);
        return { abortSignal: () => Promise.resolve(answer) };
      },
    };
  },
}));

const adminModule = await import("../../../apps/admin/proxy");
const missionaryModule = await import("../../../apps/missionary/proxy");
const donorModule = await import("../../../apps/donor/proxy");

function home(
  tenantId: string,
  overrides: Record<string, unknown> = {},
): Answer {
  return {
    data: [
      {
        tenant_id: tenantId,
        site_id: null,
        generation: 3,
        surfaces: ["website", "donor_account", "staff", "missionary"],
        state: "active",
        is_home: true,
        ...overrides,
      },
    ],
    error: null,
  };
}

const NAME_ORIGIN = "http://name-a.localhost:25060";
const NAME_HOST = "name-a.localhost:25060";
const ADMIN_INTERNAL = "http://localhost:25061";
const MISSIONARY_INTERNAL = "http://localhost:25062";

let adminKey: string;
let missionaryKey: string;

function freshKey() {
  return randomBytes(32).toString("hex").slice(0, 32);
}

type Init = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

async function stamped(
  app: "admin" | "missionary",
  path: string,
  init: Init = {},
) {
  const key = app === "admin" ? adminKey : missionaryKey;
  const stamp = await signFrontStamp(NAME_ORIGIN, `/${app}`, key);
  const internal = app === "admin" ? ADMIN_INTERNAL : MISSIONARY_INTERNAL;
  const request = new NextRequest(`${internal}/${app}${path}`, {
    ...init,
    headers: {
      host: internal.slice("http://".length),
      [FRONT_ORIGIN_HEADER]: NAME_ORIGIN,
      [FRONT_STAMP_HEADER]: stamp,
      ...init.headers,
    },
    nextConfig: { basePath: `/${app}` },
  });
  return app === "admin"
    ? adminModule.proxy(request)
    : missionaryModule.proxy(request);
}

function unstamped(app: "admin" | "missionary", path: string, init: Init = {}) {
  const internal = app === "admin" ? ADMIN_INTERNAL : MISSIONARY_INTERNAL;
  const request = new NextRequest(`${internal}/${app}${path}`, {
    ...init,
    nextConfig: { basePath: `/${app}` },
  });
  return app === "admin"
    ? adminModule.proxy(request)
    : missionaryModule.proxy(request);
}

function forwarded(response: Response, name: string) {
  return response.headers.get(`x-middleware-request-${name}`);
}

function expectRefused(response: Response, label: string, status = 404) {
  expect(response.status, label).toBe(status);
  expect(response.headers.get("cache-control"), label).toBe("no-store");
  expect(response.headers.get("set-cookie"), label).toBeNull();
  expect(response.headers.get("x-middleware-next"), label).toBeNull();
  expect(response.headers.get("x-middleware-rewrite"), label).toBeNull();
}

beforeEach(() => {
  resetFrontConfigLogForTests();
  adminKey = freshKey();
  missionaryKey = freshKey();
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

function useMissionary() {
  vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
  vi.stubEnv("FRONT_STAMP_KEY", missionaryKey);
}

const ADMIN_PATHS: Array<[string, string, Init]> = [
  ["a page", "/donors", {}],
  ["an RSC request", "/donors", { headers: { rsc: "1" } }],
  [
    "a prefetch",
    "/donors",
    { headers: { "next-router-prefetch": "1", purpose: "prefetch" } },
  ],
  ["an API GET", "/api/admin/funds", {}],
  [
    "an API POST",
    "/api/admin/funds",
    {
      method: "POST",
      headers: { "content-type": "application/json", origin: NAME_ORIGIN },
      body: "{}",
    },
  ],
  [
    "a server action",
    "/donors",
    {
      method: "POST",
      headers: { "next-action": "abc123", origin: NAME_ORIGIN },
    },
  ],
  ["/web-studio", "/web-studio", {}],
  ["/web-studio/api", "/web-studio/api/pages", {}],
  ["/login", "/login", {}],
  ["/invite/x", "/invite/x", {}],
];

const MISSIONARY_PATHS: Array<[string, string, Init]> = [
  ["a page", "/donors", {}],
  ["an RSC request", "/donors", { headers: { rsc: "1" } }],
  [
    "a prefetch",
    "/donors",
    { headers: { "next-router-prefetch": "1", purpose: "prefetch" } },
  ],
  ["an API GET", "/api/missionary/profile", {}],
  [
    "an API POST",
    "/api/missionary/profile",
    {
      method: "POST",
      headers: { "content-type": "application/json", origin: NAME_ORIGIN },
      body: "{}",
    },
  ],
  [
    "a server action",
    "/donors",
    {
      method: "POST",
      headers: { "next-action": "abc123", origin: NAME_ORIGIN },
    },
  ],
  ["/login", "/login", {}],
  ["/invite/x", "/invite/x", {}],
];

const REFUSED_NAMES: Array<[string, () => Answer]> = [
  ["an unknown name", () => ({ data: [], error: null })],
  ["a name that is not home", () => home(TA, { is_home: false })],
  [
    "a home without the surface",
    () => home(TA, { surfaces: ["website", "donor_account"] }),
  ],
];

// N5 part 2 (AL-2671) retired the on-mode half of this file: Mission Control
// and the missionary workspace no longer serve an organization's name, so a
// stamp naming one is refused before any lookup or session read
// (organization-name-refusals.test.ts). What stays is the off-mode guard.

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)("off (switch %s): today's behavior, no lookup", (_label, value) => {
  beforeEach(() => {
    state.offMode = true;
    if (value === undefined) vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
    else vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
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
    expect(new URL(response.headers.get("location")!).pathname).toBe(
      "/choose-organization",
    );
    expect(state.lookupClients).toBe(0);
  });
});
