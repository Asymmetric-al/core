import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  resetFrontConfigLogForTests,
  signFrontStamp,
} from "../../../packages/auth/front";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const ROW_FINANCE = "00000000-0000-4000-8000-000000000201";
const ROW_B_FINANCE = "00000000-0000-4000-8000-000000000204";
const ROW_MISS = "00000000-0000-4000-8000-000000000203";

const state = vi.hoisted<{
  userId: string | null;
  rows: unknown[];
  forwarded: Map<string, string>;
}>(() => ({
  userId: null,
  rows: [],
  forwarded: new Map<string, string>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Keep the proxy and subsequent layout on the same selected identity, membership rows and profile while following redirects between Core's workspace addresses without an Auth service.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: state.userId ? { id: state.userId } : null },
        error: null,
      }),
    },
    from: (table: string) => {
      if (table !== "profiles") {
        throw new Error(table);
      }

      return {
        select: () => ({
          eq: () => ({
            single: async () => ({ data: { id: "profile-1" }, error: null }),
          }),
        }),
      };
    },
    rpc: (fn: string) =>
      fn === "check_staff_session"
        ? {
            abortSignal: async () => ({
              data: { state: "unrestricted" },
              error: null,
            }),
          }
        : Promise.resolve({ data: state.rows, error: null }),
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Next connection() throws outside a render request. The layout must read the forwarded headers and establish the selected workspace after this call.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  connection: async () => undefined,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Feed the proxy's actual forwarded headers into the next layout read, including header presence and an empty cookie store, without a running Next request.
vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => state.forwarded.get(name) ?? null,
    has: (name: string) => state.forwarded.has(name),
  }),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));

const adminModule = await import("../../../apps/admin/proxy");
const missionaryModule = await import("../../../apps/missionary/proxy");

const { readDocumentScope } =
  await import("../../../packages/auth/tenant-server");

const { getAuthContext } = await import("../../../packages/auth/context");

const { stripTenantAddress } =
  await import("../../../packages/auth/tenant-address");

const FRONT_ORIGIN = "https://one.asymmetric.al";

const HOSTS = {
  admin: "https://admin-internal.asymmetric.al",
  missionary: "https://missionary-internal.asymmetric.al",
} as const;

const unexpectedLookup = vi.fn(async () => {
  throw new Error("No lookup on Core's name");
});

let key: string;

function staffRow(id: string, tenantId: string) {
  return {
    id,
    user_id: USER,
    tenant_id: tenantId,
    role: "staff",
    staff_role: "finance",
    is_tenant_admin: false,
    updated_at: "2026-11-24T00:00:00.000000+00:00",
  };
}

function followRedirect(pathname: string, base: string) {
  expect(pathname.startsWith(base), pathname).toBe(true);

  return pathname.slice(base.length) || "/";
}

async function visit(app: "admin" | "missionary", path: string) {
  const base = `/${app}`;
  vi.stubEnv("CORE_APP_BASE_PATH", base);
  vi.stubEnv("FRONT_STAMP_KEY", key);
  const proxy = app === "admin" ? adminModule.proxy : missionaryModule.proxy;
  let current = path;

  for (let hop = 0; hop < 4; hop += 1) {
    const stamp = await signFrontStamp(FRONT_ORIGIN, base, key);

    const response = await proxy(
      new NextRequest(`${HOSTS[app]}${base}${current}`, {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: stamp,
          cookie: "__Host-sb-example-auth-token=x",
        },
        nextConfig: { basePath: base },
      }),
    );

    const location = response.headers.get("location");

    const next =
      location && response.status >= 300 && response.status < 400
        ? new URL(location, FRONT_ORIGIN).pathname
        : null;

    if (next !== null) {
      current = followRedirect(next, base);
      continue;
    }

    expect(response.status, current).toBe(200);
    state.forwarded = new Map();

    for (const [name, value] of response.headers) {
      if (name.startsWith("x-middleware-request-")) {
        state.forwarded.set(name.slice("x-middleware-request-".length), value);
      }
    }

    return current;
  }

  throw new Error(`${app} ${path} did not settle`);
}

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.stubGlobal("fetch", unexpectedLookup);
  resetFrontConfigLogForTests();
  key = randomBytes(32).toString("hex").slice(0, 32);
  state.userId = USER;
  state.rows = [];
  state.forwarded = new Map();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (unexpectedLookup.mock.calls.length > 0) {
    throw new Error("Core dashboard requested an organization lookup");
  }
});

describe("with the switch on, Mission Control and the missionary workspace render on Core's name (AL-2671)", () => {
  it("a staff member with one assignment goes from / to a workspace page whose layout has a scope, never to the chooser", async () => {
    state.rows = [staffRow(ROW_FINANCE, TA)];
    const page = await visit("admin", "/");
    expect(page).not.toContain("choose-organization");
    expect(page.startsWith(`/${TA}`)).toBe(true);
    const scope = await readDocumentScope(await getAuthContext());
    expect(scope).toMatchObject({ tenantId: TA, assignmentId: ROW_FINANCE });
  });

  it("a staff member with several assignments picks one and its page's layout has that organization's scope", async () => {
    state.rows = [staffRow(ROW_FINANCE, TA), staffRow(ROW_B_FINANCE, TB)];

    for (const [tenantId, rowId] of [
      [TA, ROW_FINANCE],
      [TB, ROW_B_FINANCE],
    ] as const) {
      const page = await visit("admin", `/${tenantId}~finance/donors`);
      expect(page).not.toContain("choose-organization");
      const scope = await readDocumentScope(await getAuthContext());
      expect(scope).toMatchObject({ tenantId, assignmentId: rowId });
    }
  });

  it("a missionary with one assignment goes from / to a workspace page whose layout has a scope", async () => {
    state.rows = [
      {
        id: ROW_MISS,
        user_id: USER,
        tenant_id: TA,
        role: "missionary",
        staff_role: null,
        is_tenant_admin: false,
        updated_at: "2026-11-24T00:00:00.000000+00:00",
      },
    ];
    const page = await visit("missionary", "/");
    expect(page).not.toContain("choose-organization");
    const scope = await readDocumentScope(await getAuthContext());
    expect(scope).toMatchObject({ tenantId: TA, assignmentId: ROW_MISS });
  });
});

describe("with the switch on, page addresses on Core's name carry the organization's ID (AL-2671)", () => {
  it("the route pathname drops the organization prefix, with or without a sub-role", () => {
    expect(stripTenantAddress(`/${TA}~finance/donors`)).toBe("/donors");
    expect(stripTenantAddress(`/${TA}/donors?x=1`)).toBe("/donors?x=1");
    expect(stripTenantAddress(`/${TA}`)).toBe("/");
  });
});
