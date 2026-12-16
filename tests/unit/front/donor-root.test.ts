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
import {
  D_A,
  donorRequest,
  hostRow,
  resetOnMode,
  TA,
  USER_D,
} from "./donor-admission/fixtures";

import type { Answer } from "./donor-admission/fixtures";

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
    callIndex: number,
  ) => Answer,
}));

beforeEach(() => stubSupabasePublicEnv());

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        return { data: { user: state.userId ? { id: state.userId } : null } };
      },
      signOut: async () => ({ error: null }),
    },
    rpc: async (fn: string) => {
      if (fn === "current_user_assignments") {
        return { data: state.rows, error: null };
      }

      if (fn === "check_staff_session") {
        return { data: { state: "unrestricted" }, error: null };
      }

      throw new Error(fn);
    },
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (fn: string, args: { p_host: string }) => {
      if (fn !== "resolve_verified_host") {
        throw new Error(fn);
      }

      state.lookups.push(args.p_host);

      return {
        abortSignal: () => Promise.resolve(state.answer(args.p_host, 1)),
      };
    },
  }),
}));

const donor = await import("../../../apps/donor/proxy");

const STAFF_A = {
  ...D_A,
  id: "00000000-0000-4000-8000-000000000999",
  role: "staff",
  staff_role: "admin",
};

const SESSION = { headers: { cookie: "sb-example-auth-token=x" } };
const ACTIVE = "active.hope-mission.org";

function reset(mode: "off" | "on") {
  if (mode === "on") {
    resetOnMode(state);
  } else {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  }

  state.userId = null;
  state.rows = [];
  state.refreshCookie = false;
  state.sessionReads = 0;
  state.lookups = [];
  state.answer = (host) =>
    host === ACTIVE ? hostRow(TA) : { data: [], error: null };
}

function expectRootRedirect(
  response: Response,
  location: string,
  host: string,
) {
  expect(response.status).toBe(307);
  const redirect = response.headers.get("location");
  assert.isNotNull(redirect);
  const target = new URL(redirect);
  expect(target.host).toBe(host);
  expect(`${target.pathname}${target.search}`).toBe(location);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  expect(response.headers.get("x-middleware-next")).toBeNull();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(["off", "on"] as const)("routing mode %s", (mode) => {
  beforeEach(() => reset(mode));

  it("Core's donor root never renders, even with no identity-provider address or key: it answers the signed-out redirect with no session read", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);

    for (const host of ["localhost:25160", "give.asymmetric.al"]) {
      expectRootRedirect(
        await donor.proxy(
          donorRequest(host, "/", { headers: SESSION.headers }),
        ),
        "/login",
        host,
      );
    }

    expect(state.sessionReads).toBe(0);
    expect(state.lookups).toEqual([]);
  });

  it.each(["localhost:25160", "give.asymmetric.al"])(
    "Core's donor root on %s sends a signed-out visitor to /login",
    async (host) => {
      for (const method of ["GET", "HEAD"]) {
        expectRootRedirect(
          await donor.proxy(donorRequest(host, "/", { method })),
          "/login",
          host,
        );
      }

      expectRootRedirect(
        await donor.proxy(donorRequest(host, "/?next=%2F%2Fevil.example")),
        "/login",
        host,
      );
      expect(state.lookups).toEqual([]);
    },
  );

  it("sends a signed-in donor to /donor-dashboard", async () => {
    state.userId = USER_D;
    state.rows = [D_A];
    expectRootRedirect(
      await donor.proxy(donorRequest("give.asymmetric.al", "/", SESSION)),
      "/donor-dashboard",
      "give.asymmetric.al",
    );
    expect(state.lookups).toEqual([]);
  });

  it("sends a signed-in person with no donor row to /no-access in one step", async () => {
    for (const rows of [[], [STAFF_A]]) {
      state.userId = USER_D;
      state.rows = rows;
      expectRootRedirect(
        await donor.proxy(donorRequest("give.asymmetric.al", "/", SESSION)),
        "/no-access",
        "give.asymmetric.al",
      );
      expect(state.lookups).toEqual([]);
    }
  });

  it("a signed-in person refused the donor area lands on /no-access, never back on /", async () => {
    state.userId = USER_D;
    state.rows = [STAFF_A];

    const response = await donor.proxy(
      donorRequest("give.asymmetric.al", "/donor-dashboard", SESSION),
    );

    expect(response.status).toBe(307);
    const redirect = response.headers.get("location");
    assert.isNotNull(redirect);
    expect(new URL(redirect).pathname).toBe("/no-access");
  });

  it("an organization's active name keeps its own answer for /, the empty 404 while releases are off, without a session read or a Core redirect", async () => {
    state.userId = USER_D;
    state.rows = [D_A];
    const response = await donor.proxy(donorRequest(ACTIVE, "/", SESSION));
    expect(response.headers.get("location")).toBeNull();
    expect(response.status).toBe(404);
    expect(response.headers.get("x-middleware-next")).toBeNull();
    expect(state.sessionReads).toBe(0);
  });

  it("reads the hermetic E2E bypass session at the root as it does on a protected page: a bypass donor goes to /donor-dashboard, no cookie to /login", async () => {
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");

    const { createE2EAuthCookieValue } =
      await import("../../../packages/auth/e2e-auth");

    const value = await createE2EAuthCookieValue({
      userId: USER_D,
      role: "donor",
      tenantId: TA,
    });

    expectRootRedirect(
      await donor.proxy(
        donorRequest("localhost:3005", "/", {
          headers: { cookie: `asym_e2e_auth_donor=${value}` },
        }),
      ),
      "/donor-dashboard",
      "localhost:3005",
    );
    expectRootRedirect(
      await donor.proxy(donorRequest("localhost:3005", "/")),
      "/login",
      "localhost:3005",
    );
    expect(state.lookups).toEqual([]);
  });
});
