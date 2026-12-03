import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  resetFrontConfigLogForTests,
  verifyFrontStamp,
} from "../../../packages/auth/front";

const TA = "00000000-0000-0000-0000-000000000001";
const GENERATION = "x-asym-name-generation";

type Answer = { data: unknown; error: unknown };

const state = vi.hoisted(() => ({
  lookups: [] as string[],
  answer: (() => ({ data: [], error: null })) as (host: string) => {
    data: unknown;
    error: unknown;
  },
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null } }) },
    rpc: async () => ({ data: [], error: null }),
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (fn: string, args: { p_host: string }) => {
      if (fn !== "resolve_verified_host") throw new Error(fn);
      state.lookups.push(args.p_host);
      const answer = state.answer(args.p_host);
      return { abortSignal: () => Promise.resolve(answer) };
    },
  }),
}));

const donorModule = await import("../../../apps/donor/proxy");
const adminModule = await import("../../../apps/admin/proxy");

const ADMIN_INTERNAL = "http://localhost:25071";
const MISSIONARY_INTERNAL = "http://localhost:25072";

function row(overrides: Record<string, unknown>): Answer {
  return {
    data: [
      {
        tenant_id: TA,
        site_id: null,
        generation: 4,
        surfaces: ["website", "donor_account", "staff", "missionary"],
        state: "active",
        is_home: true,
        ...overrides,
      },
    ],
    error: null,
  };
}

function folded(host: string): string {
  return host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
}

const NAMES: Record<string, Answer> = {
  "a.test": row({}),
  "r.test": row({ state: "ready" }),
  "w.test": row({ is_home: false, surfaces: ["website"] }),
};

function lookupAnswer(host: string): Answer {
  return NAMES[folded(host)] ?? { data: [], error: null };
}

let adminKey: string;
let missionaryKey: string;

beforeEach(() => {
  resetFrontConfigLogForTests();
  adminKey = randomBytes(32).toString("hex").slice(0, 32);
  missionaryKey = randomBytes(32).toString("hex").slice(0, 32);
  state.lookups = [];
  state.answer = lookupAnswer;
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  vi.stubEnv("FRONT_ADMIN_ORIGIN", ADMIN_INTERNAL);
  vi.stubEnv("FRONT_MISSIONARY_ORIGIN", MISSIONARY_INTERNAL);
  vi.stubEnv("FRONT_STAMP_KEY_ADMIN", adminKey);
  vi.stubEnv("FRONT_STAMP_KEY_MISSIONARY", missionaryKey);
  vi.stubEnv("FRONT_NAMES", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function atFront(
  host: string,
  path: string,
  headers: Record<string, string> = {},
) {
  return donorModule.proxy(
    new NextRequest(`http://${host}${path}`, {
      headers: { host, ...headers },
    }),
  );
}

function rewrite(response: Response) {
  return response.headers.get("x-middleware-rewrite");
}

function forwarded(response: Response, name: string) {
  return response.headers.get(`x-middleware-request-${name}`);
}

function expectRefused(response: Response, label: string, status = 404) {
  expect(response.status, label).toBe(status);
  expect(response.headers.get("cache-control"), label).toBe("no-store");
  expect(rewrite(response), label).toBeNull();
}

// N5 part 2 (AL-2671): the front admits a dashboard on Core's own names only,
// by the one Core-name rule and with no lookup. An organization's name, ready
// or active, home or not, reaches neither Mission Control nor the missionary
// workspace, and the lookup's answer or failure never decides it.
const CORE = "give.asymmetric.al";

describe("on: the front admits a dashboard on Core's name only, with no lookup", () => {
  it("routes give.asymmetric.al/admin/login to the staff app with a valid stamp and no lookup", async () => {
    const response = await atFront(CORE, "/admin/login");
    expect(rewrite(response)).toBe(`${ADMIN_INTERNAL}/admin/login`);
    const origin = forwarded(response, FRONT_ORIGIN_HEADER);
    expect(origin).toBe(`http://${CORE}`);
    expect(
      await verifyFrontStamp(
        origin,
        "/admin",
        forwarded(response, FRONT_STAMP_HEADER),
        { key: adminKey },
      ),
    ).toBe(true);
    expect(state.lookups).toEqual([]);
  });

  it.each([
    ["a.test", "/admin/x", "an active home"],
    ["a.test", "/missionary/x", "an active home"],
    ["r.test", "/admin/x", "a ready home"],
    ["w.test", "/admin/x", "active but not home, website only"],
    ["u.test", "/missionary/x", "no row"],
  ])(
    "refuses %s%s 404 no-store with no rewrite and no lookup: %s, even listed in FRONT_NAMES",
    async (host, path) => {
      vi.stubEnv("FRONT_NAMES", host);
      expectRefused(await atFront(host, path), `${host}${path}`);
      expect(state.lookups).toEqual([]);
    },
  );

  it("never lets the lookup's failure decide /admin/x", async () => {
    state.answer = () => ({ data: null, error: { message: "boom" } });
    expectRefused(await atFront("a.test", "/admin/x"), "a.test /admin/x");
    expect(rewrite(await atFront(CORE, "/admin/x"))).toBe(
      `${ADMIN_INTERNAL}/admin/x`,
    );
    expect(state.lookups).toEqual([]);
  });

  it("makes no lookup for /donor-dashboard on an organization's name (guard)", async () => {
    expectRefused(await atFront("a.test", "/donor-dashboard"), "dashboard");
    expect(state.lookups).toEqual([]);
  });

  it("strips a client x-asym-name-generation from the front's rewrite", async () => {
    const response = await atFront(CORE, "/admin/x", { [GENERATION]: "7" });
    expect(rewrite(response)).toBe(`${ADMIN_INTERNAL}/admin/x`);
    expect(forwarded(response, GENERATION)).toBeNull();
  });

  it("drops a client x-asym-name-generation on a dashboard's exempt API path (base: present at the handler)", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    vi.stubEnv("FRONT_STAMP_KEY", adminKey);
    const response = await adminModule.proxy(
      new NextRequest(
        `${ADMIN_INTERNAL}/admin/api/webhooks/stripe-payment-events`,
        {
          method: "POST",
          headers: { [GENERATION]: "7", "stripe-signature": "t=1,v1=x" },
          nextConfig: { basePath: "/admin" },
        },
      ),
    );
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(forwarded(response, GENERATION)).toBeNull();
  });
});

describe("off: the front's dashboard routing is as today (guards)", () => {
  it("routes nothing to a dashboard and looks nothing up for /admin/x", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
    const response = await atFront("a.test", "/admin/x");
    expect(rewrite(response)).not.toBe(`${ADMIN_INTERNAL}/admin/x`);
    expect(state.lookups).toEqual([]);
  });
});
