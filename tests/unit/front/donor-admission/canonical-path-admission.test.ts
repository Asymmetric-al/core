import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import { D_A, D_B, donorRequest, expectRefused, USER_D } from "./fixtures";

import type { AdmissionState } from "./fixtures";

const state = vi.hoisted<AdmissionState>(() => ({
  userId: null,
  rows: [],
  refreshCookie: false,
  sessionReads: 0,
  lookups: [],
  lookupClients: 0,
  offMode: true,
  answer: () => ({ data: [], error: null }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2676: Every spelling of a protected address must meet the same signed-in and signed-out answers, without a session or a database.
vi.mock("@supabase/ssr", async () => {
  const { sessionClient } = await import("./mock-clients");

  return sessionClient(state);
});

const CORE = "give.asymmetric.al";

const GIVING_ENV = {
  GUEST_GIVING_ENABLED: "true",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_51giving",
};

const CHECKOUT_SPELLINGS = [
  "/checkout",
  "/%63heckout",
  "/%63%68%65%63%6b%6f%75%74",
  "/%63%68%65%63%6B%6F%75%74",
  "/checkout/",
  "/%63heckout/",
  "/./checkout",
  "/%2e/checkout",
  "/foo/../checkout",
  "/foo/%2E%2e/checkout",
  "/checkout.rsc",
  "/%63heckout.rsc",
  "/checkout.segments/_tree.segment.rsc",
  "/checkout.segments/_tree.segment",
  "/%63heckout.segments/_tree.segment.rsc",
];

const DASHBOARD_SPELLINGS = [
  ["/donor-dashboard", "/donor-dashboard"],
  ["/%64onor-dashboard", "/donor-dashboard"],
  ["/donor%2ddashboard", "/donor-dashboard"],
  ["/donor%2Ddashboard", "/donor-dashboard"],
  ["/donor-dashboard/", "/donor-dashboard"],
  ["/donor-dashboard.rsc", "/donor-dashboard"],
  ["/donor-dashboard.segments/_tree.segment.rsc", "/donor-dashboard"],
  ["/donor-dashboard/pledges.rsc", "/donor-dashboard/pledges"],
  ["/%64onor-dashboard/settings", "/donor-dashboard/settings"],
  ["/donor-dashboard/%73ettings", "/donor-dashboard/settings"],
] as const;

const REFUSED_SPELLINGS = [
  "//checkout",
  "///checkout",
  "/checkout//",
  "//donor-dashboard",
  "/donor-dashboard//settings",
  "/%2563heckout",
  "/%2564onor-dashboard",
  "/%zzcheckout",
  "/%zz/checkout",
  "/checkout%",
  "/checkout/%E0%A4%A",
  "/checkout%2f",
  "/checkout%2F",
  "/%2fcheckout",
  "/donor-dashboard%2fsettings",
  "/donor-dashboard%5csettings",
  "/%63heckout%2er%73c",
  "/checkout%2ersc",
  "/checkout.rsc.rsc",
  "/checkout.segments/_tree",
  "//evil.com",
  "//evil.com/checkout",
  "/%2f/evil.com",
  "/%2fevil.com",
  "/\\evil.com",
  "/%5cevil.com",
  "/%5c%5cevil.com",
];

async function loadProxy() {
  vi.resetModules();

  return (await import("../../../../apps/donor/proxy")).proxy;
}

type Proxy = Awaited<ReturnType<typeof loadProxy>>;

async function signInTarget(proxy: Proxy, path: string) {
  const response = await proxy(donorRequest(CORE, path));

  expect(response.headers.get("x-middleware-next"), path).toBeNull();
  expect(response.status, path).toBe(307);

  const location = new URL(response.headers.get("location") ?? "");

  expect(location.origin, path).toBe(`http://${CORE}`);
  expect(location.pathname, path).toBe("/login");

  return location.searchParams.get("next");
}

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
  vi.stubEnv("GUEST_GIVING_ENABLED", "false");
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
  state.userId = null;
  state.rows = [];
  state.sessionReads = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Core's donor host decides on the page Next.js serves, not on its spelling (AL-2676)", () => {
  it.each(CHECKOUT_SPELLINGS)(
    "sends a signed-out visitor at %s to sign in and back to /checkout while guest giving is off",
    async (path) => {
      const proxy = await loadProxy();

      await expect(signInTarget(proxy, `${path}?fund_id=one`)).resolves.toBe(
        "/checkout?fund_id=one",
      );
    },
  );

  it.each(DASHBOARD_SPELLINGS)(
    "sends a signed-out visitor at %s to sign in and back to %s",
    async (path, page) => {
      const proxy = await loadProxy();

      await expect(signInTarget(proxy, path)).resolves.toBe(page);
    },
  );

  it.each(DASHBOARD_SPELLINGS)(
    "refuses a signed-in person with no donor row at %s",
    async (path) => {
      state.userId = USER_D;
      state.rows = [{ ...D_A, role: "missionary" }];
      const proxy = await loadProxy();
      const response = await proxy(donorRequest(CORE, path));

      expect(response.headers.get("x-middleware-next")).toBeNull();
      expect(new URL(response.headers.get("location") ?? "").pathname).toBe(
        "/no-access",
      );
    },
  );

  it.each(REFUSED_SPELLINGS)(
    "answers 404 at %s, signed in or not, and redirects nowhere",
    async (path) => {
      const proxy = await loadProxy();

      for (const userId of [null, USER_D]) {
        state.userId = userId;
        state.rows = userId ? [D_A] : [];
        await expectRefused(await proxy(donorRequest(CORE, path)), path);
      }

      expect(state.sessionReads).toBe(0);
    },
  );

  it("fails closed on other spellings when the Supabase settings are missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      const proxy = await loadProxy();

      for (const path of ["/%63heckout", "/checkout.rsc"]) {
        await expect(signInTarget(proxy, path)).resolves.toBe("/checkout");
      }
    } finally {
      log.mockRestore();
    }
  });
});

describe("people who may open the page still do", () => {
  it.each(CHECKOUT_SPELLINGS)(
    "opens %s for a donor of several organizations",
    async (path) => {
      state.userId = USER_D;
      state.rows = [D_A, D_B];
      const proxy = await loadProxy();
      const response = await proxy(donorRequest(CORE, path));

      expect(response.status).toBe(200);
      expect(response.headers.get("x-middleware-next")).toBe("1");
    },
  );

  it.each(DASHBOARD_SPELLINGS)("opens %s for a donor", async (path) => {
    state.userId = USER_D;
    state.rows = [D_A];
    const proxy = await loadProxy();
    const response = await proxy(donorRequest(CORE, path));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("opens checkout for a guest while guest giving is on, and still guards the dashboard", async () => {
    for (const [name, value] of Object.entries(GIVING_ENV)) {
      vi.stubEnv(name, value);
    }

    const proxy = await loadProxy();

    for (const path of CHECKOUT_SPELLINGS) {
      const response = await proxy(donorRequest(CORE, path));

      expect(response.status, path).toBe(200);
      expect(response.headers.get("x-middleware-next"), path).toBe("1");
    }

    await expect(signInTarget(proxy, "/%64onor-dashboard")).resolves.toBe(
      "/donor-dashboard",
    );
  });

  it.each([
    "/login",
    "/%6cogin",
    "/login.rsc",
    "/register/",
    "/%66orgot-password",
    "/no-access.rsc",
    "/auth/%63allback",
  ])("keeps %s open to a signed-out visitor", async (path) => {
    const proxy = await loadProxy();
    const response = await proxy(donorRequest(CORE, path));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["/login", "/%6cogin", "/login/", "/login.rsc"])(
    "sends a signed-in donor away from %s",
    async (path) => {
      state.userId = USER_D;
      state.rows = [D_A];
      const proxy = await loadProxy();
      const response = await proxy(donorRequest(CORE, path));

      expect(new URL(response.headers.get("location") ?? "").pathname).toBe(
        "/donor-dashboard",
      );
    },
  );
});
