import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BARE_B,
  D_A,
  D_B,
  donorRequest,
  expectRefused,
  forwarded,
  HOME_A,
  NAME,
  resetOnMode,
  SECOND_A,
  SITE_A,
  TA,
  TB,
  USER_D,
} from "./fixtures";

import type { Answer } from "./fixtures";

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: [] as unknown[],
  refreshCookie: true,
  sessionReads: 0,
  lookups: [] as string[],
  homeReads: [] as string[],
  lookupClients: 0,
  offMode: false,
  answer: (() => ({ data: [], error: null })) as (
    host: string,
    callIndex: number,
  ) => Answer,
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
    if (state.offMode) {
      throw new Error("no lookup client when the switch is off");
    }
    state.lookupClients += 1;
    return {
      rpc: (fn: string, args: { p_host: string }) => {
        if (fn === "resolve_home_host") {
          state.homeReads.push(args.p_host);
          return {
            abortSignal: () =>
              Promise.resolve({
                data: [{ primary_domain: "home-a.localhost" }],
                error: null,
              }),
          };
        }
        if (fn !== "resolve_verified_host") throw new Error(fn);
        state.lookups.push(args.p_host);
        const answer = state.answer(args.p_host, state.lookups.length);
        return { abortSignal: () => Promise.resolve(answer) };
      },
    };
  },
}));

const donorModule = await import("../../../../apps/donor/proxy");

beforeEach(() => {
  resetOnMode(state);
  state.homeReads = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// N5 part 2 (AL-2671): an organization's name serves its website and nothing
// else. Sign-in, sign-up, recovery, the callbacks, the dashboard, the API and
// every other account path are refused there before the lookup, with no home
// read and no session read; there is no redirect to a home name any more.
const ACCOUNT_PATHS = [
  "/login",
  "/register",
  "/forgot-password",
  "/forgot-password/callback",
  "/auth/callback",
  "/donor-dashboard",
  "/donor-dashboard/settings",
  "/checkout",
  "/no-access",
  "/api/profile",
];

async function expectAccountPathsRefused(host: string) {
  state.userId = USER_D;
  state.rows = [D_A, D_B];
  for (const path of ACCOUNT_PATHS) {
    state.lookups = [];
    state.homeReads = [];
    state.sessionReads = 0;
    await expectRefused(
      await donorModule.proxy(donorRequest(host, path)),
      `${host} ${path}`,
    );
    expect(state.sessionReads, path).toBe(0);
    expect(state.lookups, path).toEqual([]);
    expect(state.homeReads, path).toEqual([]);
  }
  state.userId = null;
}

describe("on: per-surface path admission across bare-b, site-a, second-a and ready-b", () => {
  it("bare-b, with no website surface, refuses every path", async () => {
    for (const path of ["/", "/workers", "/privacy", "/terms"]) {
      state.lookups = [];
      state.sessionReads = 0;
      await expectRefused(
        await donorModule.proxy(
          donorRequest(BARE_B, path, { headers: { [NAME]: TA } }),
        ),
        path,
      );
      expect(state.sessionReads).toBe(0);
      expect(state.lookups).toEqual([BARE_B]);
    }
    await expectAccountPathsRefused(BARE_B);
  });

  it("site-a forwards website and both paths with A and refuses every account path before the lookup", async () => {
    for (const path of [
      "/",
      "/workers",
      "/privacy",
      "/terms",
      "/cookies",
      "/help/about",
    ]) {
      const res = await donorModule.proxy(
        donorRequest(SITE_A, path, { headers: { [NAME]: TB } }),
      );
      expect(res.headers.get("x-middleware-next"), path).toBe("1");
      expect(forwarded(res, NAME), path).toBe(TA);
    }
    await expectAccountPathsRefused(SITE_A);
  });

  it("second-a forwards website paths with A and refuses every account path before the lookup", async () => {
    const home = await donorModule.proxy(donorRequest(SECOND_A, "/"));
    expect(home.headers.get("x-middleware-next")).toBe("1");
    expect(forwarded(home, NAME)).toBe(TA);
    await expectAccountPathsRefused(SECOND_A);
  });

  it("home-a, a home name, refuses every account path before the lookup too", async () => {
    await expectAccountPathsRefused(HOME_A);
  });
});

const GIVING_PATHS = ["/checkout", "/api/checkout/config", "/api/donate"];

async function freshProxy() {
  vi.resetModules();
  return (await import("../../../../apps/donor/proxy")).proxy;
}

function openGiving() {
  vi.stubEnv("GUEST_GIVING_ENABLED", "true");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "1x00000000000000000000AA");
  vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_51giving");
}

describe("AL-2681 PR 2b item zero 3: the giving routes on a website-only name, behind the switch and every control", () => {
  it("on, giving open: a website-only Site name forwards the checkout, the config read and the intake with its organization, signed out and never sent to sign-in", async () => {
    openGiving();
    const proxy = await freshProxy();
    for (const path of GIVING_PATHS) {
      state.lookups = [];
      const res = await proxy(
        donorRequest(SITE_A, path, { headers: { [NAME]: TB } }),
      );
      expect(res.headers.get("x-middleware-next"), path).toBe("1");
      expect(forwarded(res, NAME), path).toBe(TA);
      expect(state.lookups, path).toEqual([SITE_A]);
    }
  });

  // N5 part 2 (AL-2671): a name with no website surface serves no giving.
  it("on, giving open: an account-only home refuses the checkout", async () => {
    openGiving();
    const proxy = await freshProxy();
    await expectRefused(
      await proxy(
        donorRequest(BARE_B, "/checkout", { headers: { [NAME]: TA } }),
      ),
      "bare-b /checkout",
    );
  });

  it.each([
    ["GUEST_GIVING_ENABLED", "false"],
    ["TURNSTILE_SECRET_KEY", ""],
    ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", ""],
    ["NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_live_51giving"],
  ])(
    "guard: with %s set to %j the giving routes stay account roots, refused on a website-only Site name",
    async (name, value) => {
      openGiving();
      vi.stubEnv(name, value);
      const proxy = await freshProxy();
      for (const path of GIVING_PATHS)
        await expectRefused(await proxy(donorRequest(SITE_A, path)), path);
    },
  );

  it("off, giving open: the checkout is not a protected path, so a signed-out visitor is not sent to sign-in", async () => {
    openGiving();
    const proxy = await freshProxy();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    const res = await proxy(donorRequest(SITE_A, "/checkout"));
    expect(res.status).not.toBe(307);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  // N5 part 2 (AL-2671): signed-in giving lives on Core's name only; an
  // organization's name refuses the closed checkout outright.
  it("guard: off, giving closed: a signed-out visitor to the checkout on Core's name is sent to sign-in with the gift kept, and refused on an organization's name", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    const proxy = await freshProxy();
    await expectRefused(
      await proxy(donorRequest(SITE_A, "/checkout?fund_id=f-1&amount=25")),
      "site-a /checkout",
    );
    const res = await proxy(
      donorRequest("localhost:25160", "/checkout?fund_id=f-1&amount=25"),
    );
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toContain("/checkout");
  });
});

const GENERATION = "x-asym-name-generation";
const DOORWAY = `/auth/link/${"a".repeat(43)}`;

// N5 part 2 (AL-2671): the doorway, recovery, registration and the change of
// e-mail live on Core's names only. On an organization's name, a home among
// them, they are refused before the lookup and carry nothing.
describe("AL-2671 N4 2a: the donor doorway and the recovery request on an organization's name", () => {
  it("on a home, the doorway and the recovery request are refused before the lookup", async () => {
    for (const [path, method] of [
      [DOORWAY, "GET"],
      [DOORWAY, "POST"],
      ["/api/auth/recovery", "POST"],
      ["/api/auth/registration", "POST"],
    ] as const) {
      state.lookups = [];
      const res = await donorModule.proxy(
        donorRequest(HOME_A, path, {
          method,
          headers: {
            [GENERATION]: "99",
            ...(method === "POST"
              ? {
                  origin: `http://${HOME_A}`,
                  "sec-fetch-site": "same-origin",
                }
              : {}),
          },
        }),
      );
      await expectRefused(res, path);
      expect(forwarded(res, GENERATION), path).toBeNull();
      expect(state.lookups, path).toEqual([]);
    }
  });

  it("refuses a signed-in donor's change of e-mail request there (N4 2c, ruling D3)", async () => {
    state.userId = USER_D;
    state.rows = [D_A];
    const res = await donorModule.proxy(
      donorRequest(HOME_A, "/api/auth/email-change", {
        method: "POST",
        headers: {
          [GENERATION]: "99",
          origin: `http://${HOME_A}`,
          "sec-fetch-site": "same-origin",
        },
      }),
    );
    await expectRefused(res, "email-change");
    expect(state.sessionReads).toBe(0);
  });

  it("guard: every other donor path keeps forwarding the organization alone, whatever the client sends", async () => {
    state.userId = USER_D;
    state.rows = [D_A];
    for (const path of [
      "/",
      "/privacy",
      "/donor-dashboard",
      "/api/profile",
      "/forgot-password",
      "/register",
      "/api/auth/registrations",
      "/api/auth/email-changes",
      "/auth/linked",
    ]) {
      const res = await donorModule.proxy(
        donorRequest(HOME_A, path, { headers: { [GENERATION]: "3" } }),
      );
      expect(forwarded(res, GENERATION), path).toBeNull();
    }
  });
});
