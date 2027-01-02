import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionCookiePolicy } from "../../../../packages/database/session-cookie";
import { stubOpenGuestGiving } from "../../helpers/guest-giving-env";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import {
  D_A,
  D_B,
  donorRequest,
  expectRefused,
  forwarded,
  freshKey,
  TA,
  TB,
} from "./fixtures";

import type { Init } from "./fixtures";

const ACCOUNT = "x-asym-account-tenant";

const DEADLINES = {
  user_id: D_A.user_id,
  session_id: "00000000-0000-4000-8000-0000000000ee",
  idle_ends_at: "2026-12-28T11:00:00.000Z",
  ends_at: "2026-12-28T22:00:00.000Z",
  checked_at: "2026-12-28T10:00:00.000Z",
};

const BARE = "donor.asymmetric.al";
const AT_A = "give-hope-demo.donor.asymmetric.al";
const AT_B = "harbor-light-mission.donor.asymmetric.al";
const THIRD = "third.donor.asymmetric.al";
const TC = "00000000-0000-0000-0000-000000000003";

type HeldRow = Omit<typeof D_A, "role" | "staff_role"> & {
  role: string;
  staff_role: string | null;
};

type Rows = HeldRow[];

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: new Array<HeldRow>(),
  suspended: new Array<HeldRow>(),
  historyAt: [] as string[],
  lookups: [] as string[],
  origins: [] as string[],
  label: "give-hope-demo" as string | null,
  unavailable: "",
  asked: [] as string[],
  down: false,
  staff: "unrestricted",
  signedOut: 0,
}));

const LABELS = new Map([
  ["give-hope-demo", TA],
  ["harbor-light-mission", TB],
  ["third", TC],
  ["give-hope", TA],
]);

const CURRENT = new Map([[TA, "give-hope-demo"]]);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2671: The donor proxy reads the signed-in person's rows and their history at one organization. Vary those answers without a session or a database.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: state.userId ? { id: state.userId } : null },
        error: null,
      }),
      signOut: async (options: { scope: string }) => {
        state.asked.push(`signOut:${options.scope}`);
        state.signedOut += 1;

        if (state.unavailable === "signOut") {
          throw new Error("unavailable");
        }

        return { error: null };
      },
    },
    rpc: async (fn: string, args?: { p_tenant_id?: string }) => {
      state.asked.push(fn);

      if (state.unavailable === fn) {
        return { data: null, error: { message: "unavailable" } };
      }

      const answers = new Map<string, unknown>([
        ["current_user_assignments", state.rows],
        ["current_user_suspended_donor_assignments", state.suspended],
        ["caller_is_platform_operator", false],
        [
          "check_staff_session",
          state.staff === "active"
            ? { state: "active", ...DEADLINES }
            : { state: state.staff },
        ],
        [
          "caller_has_donor_history",
          state.historyAt.length > 0 || state.rows.length > 0,
        ],
        [
          "caller_has_donor_history_at",
          state.historyAt.includes(args?.p_tenant_id ?? ""),
        ],
      ]);

      if (!answers.has(fn)) {
        throw new Error(fn);
      }

      return { data: answers.get(fn), error: null };
    },
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2671: Count which labels the proxy asks for, and make that read fail, without a network.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (fn: string, args: { p_label?: string; p_tenant_id?: string }) => {
      if (fn === "donor_account_label" && args.p_tenant_id) {
        state.origins.push(args.p_tenant_id);

        if (state.unavailable === "donor_account_label") {
          return new Promise((resolve) => {
            setTimeout(resolve, 6000);
          });
        }

        return Promise.resolve({ data: state.label, error: null });
      }

      if (fn !== "resolve_donor_account_name" || args.p_label === undefined) {
        throw new Error(fn);
      }

      state.lookups.push(args.p_label);
      const tenant = LABELS.get(args.p_label);

      return {
        abortSignal: async () =>
          state.down
            ? { data: null, error: { message: "down" } }
            : {
                data: tenant
                  ? [
                      {
                        tenant_id: tenant,
                        display_name: args.p_label,
                        current_label: CURRENT.get(tenant) ?? args.p_label,
                      },
                    ]
                  : [],
                error: null,
              },
      };
    },
  }),
}));

vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");

const { proxy } = await import("../../../../apps/donor/proxy");

const ask = async (host: string, path: string, init: Init = {}) =>
  await proxy(donorRequest(host, path, init));

const signedIn = (
  rows: Rows,
  suspended: Rows = [],
  historyAt: string[] = [],
) => {
  state.userId = D_A.user_id;
  state.rows = rows;
  state.suspended = suspended;
  state.historyAt = historyAt;
};

const visit = async (host: string, path: string, init: Init = {}) => {
  const policy = sessionCookiePolicy({ protocol: "https:", host });

  return await ask(host, path, {
    ...init,
    headers: {
      cookie: `${policy?.name}=x; ${policy?.signalName}=x`,
      ...init.headers,
    },
  });
};

const landing = (response: Response) => {
  const location = response.headers.get("location");

  return location === null ? null : new URL(location).pathname;
};

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  vi.stubEnv("DONOR_ACCOUNT_ZONE", BARE);
  Object.assign(state, {
    userId: null,
    rows: [],
    suspended: [],
    historyAt: [],
    lookups: [],
    origins: [],
    label: "give-hope-demo",
    unavailable: "",
    asked: [],
    down: false,
    staff: "unrestricted",
    signedOut: 0,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const PATHS = [
  "/",
  "/login",
  "/register",
  "/donor-dashboard",
  "/donor-dashboard/history",
  "/no-access",
  "/auth/claim",
  "/auth/hand-off?site=x",
  "/auth/callback?code=x",
  "/api/donor-portal/billing",
  "/checkout",
  "/home",
  "/nope",
  "/admin",
  "/admin/crm",
  "/_asym/domain-probe",
];

describe("an address of nobody", () => {
  it.each(PATHS)(
    "answers 404 on %s without reading a session or the bare portal",
    async (path) => {
      signedIn([D_A]);

      for (const host of [`nobody.${BARE}`, `www.give-hope-demo.${BARE}`]) {
        await expectRefused(await visit(host, path), `${host}${path}`);
      }

      expect(state.asked).toEqual([]);
    },
  );

  it.each(PATHS)(
    "answers 503 on %s when the address cannot be read",
    async (path) => {
      state.down = true;
      signedIn([D_A]);

      await expectRefused(await visit(AT_A, path), path, 503);
      expect(state.asked).toEqual([]);
    },
  );
});

describe("an organization's address", () => {
  it("tells the app which organization it is, on pages and on the API, signed in or not", async () => {
    for (const path of ["/login", "/no-access", "/api/donor-portal/billing"]) {
      const response = await ask(AT_A, path);
      expect(forwarded(response, ACCOUNT), path).toBe(TA);
      expect(forwarded(response, "x-asym-name-tenant"), path).toBeNull();
    }

    signedIn([D_A]);
    expect(forwarded(await visit(AT_A, "/donor-dashboard"), ACCOUNT)).toBe(TA);
    expect(
      forwarded(await visit(AT_A, "/api/donor-portal/billing"), ACCOUNT),
    ).toBe(TA);
  });

  it("puts its own organization in place of the one a client names", async () => {
    for (const path of ["/login", "/api/donor-portal/billing"]) {
      const response = await ask(AT_A, path, { headers: { [ACCOUNT]: TB } });
      expect(forwarded(response, ACCOUNT), path).toBe(TA);
    }

    const bare = await ask(BARE, "/login", { headers: { [ACCOUNT]: TB } });
    expect(forwarded(bare, ACCOUNT)).toBeNull();
    expect(state.lookups).toEqual(["give-hope-demo", "give-hope-demo"]);
  });

  it("opens each account of a person who has two, and refuses a third organization", async () => {
    signedIn([D_A, D_B], [], [TA, TB]);

    for (const host of [AT_A, AT_B]) {
      const response = await visit(host, "/donor-dashboard");
      expect(response.status, host).toBe(200);
      expect(landing(await visit(host, "/")), host).toBe("/donor-dashboard");
      expect(landing(await visit(host, "/login")), host).toBe(
        "/donor-dashboard",
      );
    }

    expect(landing(await visit(BARE, "/donor-dashboard"))).toBe("/no-access");
  });

  it("stays on the organization's own host when it redirects", async () => {
    signedIn([D_A, D_B]);
    const location = (await visit(AT_A, "/")).headers.get("location");
    expect(new URL(location ?? "").host).toBe(AT_A);

    state.userId = null;
    const signIn = await visit(AT_A, "/donor-dashboard/history");
    const target = new URL(signIn.headers.get("location") ?? "");
    expect(target.host).toBe(AT_A);
    expect(target.pathname + target.search).toBe(
      "/login?next=%2Fdonor-dashboard%2Fhistory",
    );
  });

  it.each([
    ["nowhere", []],
    ["only at another organization", [D_B]],
    [
      "only as staff of this one",
      [{ ...D_A, role: "staff", staff_role: "development" }],
    ],
    ["only as a missionary of this one", [{ ...D_A, role: "missionary" }]],
  ])(
    "sends a person with an account %s where it sends a stranger",
    async (_label, rows) => {
      signedIn(rows, [], rows.length > 0 ? [TB] : []);

      for (const path of ["/", "/login", "/donor-dashboard"]) {
        expect(landing(await visit(AT_A, path)), path).toBe("/auth/claim");
      }
    },
  );

  it("does not offer an account again to a person whose account here was ended", async () => {
    signedIn([], [], [TA]);
    expect(landing(await visit(AT_A, "/donor-dashboard"))).toBe("/no-access");
    expect(landing(await visit(AT_B, "/donor-dashboard"))).toBe("/auth/claim");
  });

  it.each([BARE, AT_A])(
    "keeps the gift and leaves the router key out of sign-in at %s",
    async (host) => {
      const path = "/donor-dashboard/history?gift=a%2Fb&year=2025";
      const data = { headers: { rsc: "1" } };
      const response = await ask(host, `${path}&_rsc=cache`, data);
      const target = new URL(response.headers.get("location") ?? "");
      expect(target.pathname).toBe("/login");
      expect(target.searchParams.get("next")).toBe(path);
    },
  );

  it.each([BARE, AT_A])(
    "leaves the router key out of the staff return address at %s",
    async (host) => {
      signedIn([D_A, { ...D_B, role: "staff", staff_role: "development" }]);
      state.staff = "expired";

      const response = await visit(
        host,
        "/donor-dashboard?year=2025&_rsc=cache",
        { headers: { rsc: "1" } },
      );

      const target = new URL(response.headers.get("location") ?? "");
      expect(target.pathname).toBe("/login");
      expect(target.searchParams.get("next")).toBe(
        "/donor-dashboard?year=2025",
      );
    },
  );

  it.each([BARE, AT_A])(
    "leaves the router key out of the home address at %s",
    async (host) => {
      const response = await ask(host, "/home?_rsc=cache&from=mail", {
        headers: { rsc: "1" },
      });

      const target = new URL(response.headers.get("location") ?? "");
      expect(target.pathname + target.search).toBe("/?from=mail");
    },
  );

  it("keeps the time limit of a login that also holds a staff role elsewhere", async () => {
    signedIn([D_A, { ...D_B, role: "staff", staff_role: "development" }]);
    state.staff = "active";
    const held = await visit(AT_A, "/donor-dashboard");
    expect(held.status).toBe(200);
    expect(forwarded(held, "x-asym-staff-deadlines")).toContain("idleEndsAt");

    state.staff = "expired";
    const ended = await visit(AT_A, "/donor-dashboard");
    const target = new URL(ended.headers.get("location") ?? "");
    expect(target.host).toBe(AT_A);
    expect(target.pathname).toBe("/login");
    expect(state.signedOut).toBe(1);
  });

  it("leads to the monthly gifts of the suspended organization itself, and of no other", async () => {
    signedIn([], [D_A, D_B], [TA, TB]);
    expect(landing(await visit(AT_A, "/donor-dashboard"))).toBe(
      "/auth/monthly-gifts",
    );
    expect(landing(await visit(AT_B, "/"))).toBe("/auth/monthly-gifts");
    expect(landing(await visit(THIRD, "/login"))).toBe("/auth/claim");
    expect(landing(await visit(BARE, "/donor-dashboard"))).toBe("/no-access");

    signedIn([D_A], [D_B], [TA, TB]);
    expect((await visit(AT_A, "/donor-dashboard")).status).toBe(200);
    expect(landing(await visit(AT_B, "/donor-dashboard"))).toBe(
      "/auth/monthly-gifts",
    );
    expect(landing(await visit(THIRD, "/donor-dashboard"))).toBe("/auth/claim");
  });

  it.each(["", "1"])(
    "serves no staff or missionary dashboard (paths %j)",
    async (onPaths) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", onPaths);
      vi.stubEnv("FRONT_ADMIN_ORIGIN", "http://localhost:25161");
      vi.stubEnv("FRONT_MISSIONARY_ORIGIN", "http://localhost:25162");
      vi.stubEnv("FRONT_STAMP_KEY_ADMIN", freshKey());
      vi.stubEnv("FRONT_STAMP_KEY_MISSIONARY", freshKey());
      signedIn([{ ...D_A, role: "staff", staff_role: "development" }]);

      const bare = await visit(BARE, "/admin/a.b");
      expect(
        (bare.headers.get("x-middleware-rewrite") ?? "").includes("25161"),
      ).toBe(onPaths !== "");

      for (const path of [
        "/admin",
        "/admin/crm",
        "/admin/a.b",
        "/admin/eve/v1/health",
        "/missionary/donors",
        "/missionary/a%20b",
      ]) {
        const response = await visit(AT_A, path);
        expect(
          response.headers.get("x-middleware-rewrite") ?? "",
          path,
        ).not.toMatch(/2516[12]/);
        expect(response.status, path).toBe(404);
        expect(response.headers.get("location"), path).toBeNull();
      }
    },
  );
});

describe("an address an organization had before", () => {
  const EARLIER = `give-hope.${BARE}`;

  it.each(["GET", "HEAD"])(
    "leads a %s to the same page on the current address",
    async (method) => {
      signedIn([D_A]);

      for (const path of [
        "/",
        "/login",
        "/donor-dashboard/history?year=2026&next=%2Fx",
        "/auth/link/abc",
        "//evil.example/x?next=https://evil.example",
        "/api/donor-portal/billing",
      ]) {
        const response = await ask(EARLIER, path, { method });
        expect(response.status, path).toBe(308);
        expect(response.headers.get("location"), path).toBe(
          `https://${AT_A}${path}`,
        );
        expect(response.headers.get("cache-control"), path).toBe("no-store");
        expect(response.headers.get("set-cookie"), path).toBeNull();
      }

      expect(state.asked).toEqual([]);
    },
  );

  it("serves a request that changes something where it was sent", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await ask(EARLIER, "/auth/link/abc", { method });
      expect(response.headers.get("location"), method).toBeNull();
      expect(forwarded(response, ACCOUNT), method).toBe(TA);
    }
  });

  it("answers 404 on a dashboard path as the current address does", async () => {
    const response = await ask(EARLIER, "/admin/crm");
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("the page that asks for the address of an account", () => {
  const PAGE = "/forgot-password/address";

  const notFound = (response: Response) =>
    new URL(
      response.headers.get("x-middleware-rewrite") ?? "https://none.test/",
    ).pathname === "/help/not-found";

  it.each([
    ["the shared address", BARE],
    ["an organization's address", AT_A],
  ])(
    "is reached on %s, for a visitor signed in or not",
    async (_place, host) => {
      for (const rows of [[], [D_A, D_B]]) {
        signedIn(rows);
        const answer = await visit(host, PAGE);
        expect(answer.status).toBe(200);
        expect(answer.headers.get("location")).toBeNull();
        expect(notFound(answer)).toBe(false);
      }
    },
  );

  it("is not there while organizations have no address of their own", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "");
    expect(notFound(await ask("give.asymmetric.al", PAGE))).toBe(true);
    expect(notFound(await ask("give.asymmetric.al", "/forgot-password"))).toBe(
      false,
    );
  });
});

describe("the bare address while organizations have their own", () => {
  it("sends a person with two accounts and one with none to the same page", async () => {
    const seen: (string | null)[][] = [];

    for (const [rows, historyAt] of [
      [
        [D_A, D_B],
        [TA, TB],
      ],
      [[], []],
      [[], [TA]],
    ] as const) {
      signedIn([...rows], [], [...historyAt]);

      const answers = await Promise.all(
        ["/", "/login", "/donor-dashboard"].map(async (path) =>
          landing(await visit(BARE, path)),
        ),
      );

      seen.push(answers);
    }

    expect(new Set(seen.map(String))).toEqual(
      new Set([["/no-access", "/no-access", "/no-access"].join(",")]),
    );
    expect(state.lookups).toEqual([]);
  });

  it.each(["GET", "HEAD"])(
    "sends a sole donor's %s to the current address with the same path and query",
    async (method) => {
      signedIn([D_A, { ...D_B, role: "missionary" }]);
      const path = "/donor-dashboard/history?year=2025&gift=a%2Fb&gift=c+d";

      const response = await visit(BARE, path, {
        method,
        headers: {
          "x-forwarded-host": AT_B,
          [ACCOUNT]: TB,
          "x-asym-tenant": TB,
        },
      });

      expect(response.status).toBe(307);
      expect(state.signedOut).toBe(method === "GET" ? 1 : 0);
      expect(response.headers.get("location")).toBe(`https://${AT_A}${path}`);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect((await visit(AT_A, path)).status).toBe(200);
      expect(state.origins).toEqual([TA]);
    },
  );

  it.each([
    "/",
    "/login",
    "/donor-dashboard",
    "/no-access",
    "/auth/monthly-gifts",
  ])(
    "counts a suspended account at %s and never selects between two accounts",
    async (path) => {
      signedIn([], [D_A]);
      expect((await visit(BARE, path)).headers.get("location")).toBe(
        `https://${AT_A}${path === "/no-access" ? "/" : path}`,
      );
      signedIn([D_A], [D_B]);
      const response = await visit(BARE, path);

      expect(response.status).toBe(path === "/no-access" ? 200 : 307);
      expect(landing(response)).toBe(
        path === "/no-access" ? null : "/no-access",
      );

      expect(state.origins).toEqual([TA]);
    },
  );

  it.each(["", "signOut"])(
    "ends only the shared session on a page load when %s is unavailable",
    async (failure) => {
      signedIn([D_A]);
      state.unavailable = failure;
      const response = await visit(BARE, "/donor-dashboard");

      expect(state.asked).toContain("signOut:local");
      expect(response.headers.get("location")).toBe(
        `https://${AT_A}/donor-dashboard`,
      );
      const cookies = response.headers.getSetCookie();
      expect(cookies.length).toBeGreaterThanOrEqual(2);
      expect(cookies.every((cookie) => cookie.includes("Max-Age=0"))).toBe(
        true,
      );
    },
  );

  it.each(["staff", "missionary"])(
    "keeps an active %s session on paths and leaves Switch account reachable",
    async (role) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      signedIn([
        D_A,
        { ...D_B, role, staff_role: role === "staff" ? "development" : null },
      ]);
      const portal = await visit(BARE, "/donor-dashboard");

      expect(portal.headers.get("location")).toBe(
        `https://${AT_A}/donor-dashboard`,
      );
      expect((await visit(BARE, "/no-access")).status).toBe(200);
      expect(state.signedOut).toBe(0);
    },
  );

  it("counts a single organization once across a suspension and clears a donor-only session on paths", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    signedIn([D_A], [D_A]);

    const response = await visit(
      BARE,
      "/login?from=mail&next=%2Fno-access%3Fretry%3D1",
    );

    expect(response.headers.get("location")).toBe(
      `https://${AT_A}/login?from=mail`,
    );
    expect(state.signedOut).toBe(1);
  });

  it("preserves a protected link through sign-in on the shared address", async () => {
    const path = "/login?next=%2Fauth%2Flink%2Fexample";
    expect((await ask(BARE, path)).status).toBe(200);
    signedIn([D_A]);
    const next = await visit(BARE, path);
    expect(landing(next)).toBe("/auth/link/example");
    expect(new URL(next.headers.get("location") ?? "").host).toBe(BARE);
    expect(state.signedOut).toBe(0);
    expect(state.origins).toEqual([]);
  });

  it("forwards a navigation data request without ending the session", async () => {
    signedIn([D_A]);

    const response = await visit(BARE, "/donor-dashboard", {
      headers: { rsc: "1" },
    });

    expect(response.headers.get("location")).toBe(
      `https://${AT_A}/donor-dashboard`,
    );
    expect(state.signedOut).toBe(0);
  });

  it.each([
    ["/donor-dashboard", { "next-router-prefetch": "1" }],
    ["/donor-dashboard", { "next-router-segment-prefetch": "/tree" }],
    ["/donor-dashboard", { "sec-purpose": "prefetch;prerender" }],
    ["/donor-dashboard", { purpose: "Prefetch" }],
    ["/donor-dashboard/history.rsc", {}],
    ["/donor-dashboard/history.segments/_tree.segment.rsc", {}],
  ] as const)(
    "keeps transport and prefetch requests on %s with %j local",
    async (path, headers) => {
      signedIn([D_A]);
      const response = await visit(BARE, path, { headers });
      expect(response.headers.get("location")).toBeNull();
      expect(state.signedOut).toBe(0);
      expect(state.origins).toEqual([]);
    },
  );

  it.each([
    ["/%64onor-dashboard?year=2025", "/donor-dashboard?year=2025"],
    ["/donor-dashboard/%68istory", "/donor-dashboard/history"],
    ["/donor-dashboard/", "/donor-dashboard"],
    ["/%6eo-access", "/"],
  ])(
    "sends a sole donor at another spelling, %s, to the same page of the current address",
    async (path, page) => {
      signedIn([D_A]);
      const response = await visit(BARE, path);

      expect(response.headers.get("location")).toBe(`https://${AT_A}${page}`);
    },
  );

  it("lets checkout decide for zero, one and two accounts while giving is open", async () => {
    vi.stubEnv("GUEST_GIVING_ENABLED", "true");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "1x00000000000000000000AA");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_51giving");
    vi.resetModules();

    const { proxy: open } = await import("../../../../apps/donor/proxy");
    const policy = sessionCookiePolicy({ protocol: "https:", host: BARE });
    const headers = { cookie: `${policy?.name}=x; ${policy?.signalName}=x` };
    const target = "/checkout?fund_id=one&amount=25.00";

    for (const rows of [[D_A, D_B], [], [D_A]]) {
      signedIn(rows);
      expect((await open(donorRequest(BARE, target, { headers }))).status).toBe(
        200,
      );

      const moved = await open(
        donorRequest(BARE, `/login?next=${encodeURIComponent(target)}`, {
          headers,
        }),
      );

      const url = new URL(moved.headers.get("location") ?? "");
      expect(url.host).toBe(BARE);
      expect(url.pathname + url.search).toBe(target);
    }

    expect(state.signedOut).toBe(0);
    expect(state.origins).toEqual([]);
  });

  it("keeps the local donor port from the configured zone", async () => {
    signedIn([D_A]);
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:25160");
    const response = await visit("localhost:25160", "/donor-dashboard");
    expect(response.headers.get("location")).toBe(
      "http://give-hope-demo.account.localhost:25160/donor-dashboard",
    );
  });

  it.each([
    "current_user_assignments",
    "current_user_suspended_donor_assignments",
  ])("serves no portal when %s cannot answer", async (fn) => {
    signedIn([D_A]);
    state.unavailable = fn;
    const response = await visit(BARE, "/donor-dashboard");
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(state.origins).toEqual([]);
  });

  it("records a missing key once without any account details", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
    vi.resetModules();

    const { ownDonorOrigin } =
      await import("../../../../packages/api/src/auth/donor-account-origin");

    const log = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      await expect(ownDonorOrigin(TA)).resolves.toBeNull();
      expect(log.mock.calls).toEqual([
        ["[auth] donor_account_origin_missing_key"],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("reports a label timeout once without identifying the person or organization", async () => {
    signedIn([D_A]);
    state.unavailable = "donor_account_label";
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);
    vi.useFakeTimers();

    try {
      const response = visit(BARE, "/donor-dashboard");
      await vi.advanceTimersByTimeAsync(3001);
      expect((await response).status).toBe(503);
      expect(log.mock.calls).toEqual([["[auth] donor_account_origin_timeout"]]);
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([null, "wrong.example.org", "a/b"])(
    "serves no portal for a missing or invalid label %j",
    async (label) => {
      signedIn([D_A]);
      state.label = label;
      const log = vi.spyOn(console, "error").mockReturnValue(undefined);

      try {
        const response = await visit(BARE, "/donor-dashboard");
        expect(response.status).toBe(503);
        expect(response.headers.get("location")).toBeNull();
        expect(log.mock.calls).toEqual([
          ["[auth] donor_account_origin_refused"],
        ]);
      } finally {
        log.mockRestore();
      }
    },
  );

  it("keeps protected actions, checkout, APIs and writes on the shared address", async () => {
    signedIn([D_A]);

    for (const path of [
      "/auth/link/earlier",
      "/auth/link/earlier/confirm",
      "/auth/callback?code=x",
      "/auth/hand-off?site=x",
      "/auth/claim",
      "/forgot-password",
      "/forgot-password/reset",
      "/forgot-password/callback",
      "/api/auth/signout",
      "/api/donor/portal",
      "/checkout?fund_id=x",
      "/login?next=%2Fcheckout%3Ffund_id%3Dx",
    ]) {
      const location = (await visit(BARE, path)).headers.get("location");
      expect(location === null || new URL(location).host === BARE, path).toBe(
        true,
      );
    }

    for (const method of ["POST", "PUT", "DELETE"]) {
      expect(
        (await visit(BARE, "/donor-dashboard", { method })).headers.get(
          "location",
        ),
      ).toBeNull();
    }

    expect(state.origins).toEqual([]);
  });

  it("keeps an expired staff session on the shared sign-in page", async () => {
    signedIn([D_A]);
    state.staff = "expired";
    expect(landing(await visit(BARE, "/donor-dashboard"))).toBe("/login");
    expect(state.origins).toEqual([]);
    expect(state.signedOut).toBe(1);
  });
});

describe("while no organization has its own address", () => {
  beforeEach(() => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
  });

  it("still opens the portal of a person with one account", async () => {
    signedIn([D_A]);
    const response = await visit(BARE, "/donor-dashboard");
    expect(response.status).toBe(200);
    expect(forwarded(response, ACCOUNT)).toBeNull();
    expect(state.origins).toEqual([]);
    expect(state.asked).not.toContain(
      "current_user_suspended_donor_assignments",
    );
  });

  it.each([...PATHS, "/admin/_next/%2e%2e/x"])(
    "answers 503 on %s at a name two or more labels below a Core name, and asks nothing",
    async (path) => {
      signedIn([D_A]);

      for (const onPaths of ["", "1"]) {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", onPaths);

        for (const host of [
          AT_A,
          `${AT_A}.`,
          `${AT_A.toUpperCase()}:443`,
          `www.${AT_A}`,
          "give-hope-demo.donor.asymmetrical.org",
        ]) {
          await expectRefused(await visit(host, path), `${host}${path}`, 503);
        }
      }

      expect(state.lookups).toEqual([]);
      expect(state.asked).toEqual([]);
    },
  );

  it("answers 503 there to a service worker too, and when the setting is no zone", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.example.org");

    const worker = await ask(AT_A, "/sw.js", {
      headers: { "service-worker": "script" },
    });

    expect(worker.status).toBe(503);
  });

  it.each([
    ["NEXT_PUBLIC_DONOR_URL", "https://give.staging.asymmetric.al"],
    ["DONOR_APP_URL", "https://give.staging.asymmetric.al/"],
    ["VERCEL_PROJECT_PRODUCTION_URL", "give.staging.asymmetric.al"],
    ["OPERATIONS_NAMES", "ops.asymmetric.al,give.staging.asymmetric.al"],
  ])("serves a deeper name that %s names", async (name, value) => {
    vi.stubEnv(name, value);
    const response = await visit("give.staging.asymmetric.al", "/login");
    expect(response.status).toBe(200);
    expect((await visit(AT_A, "/login")).status).toBe(503);
  });

  it("serves a name one label below a Core name as before", async () => {
    for (const host of [BARE, "development-donor.asymmetric.al"]) {
      expect((await visit(host, "/login")).status, host).toBe(200);
    }
  });

  it("asks an organization's own website name nothing new", async () => {
    const response = await visit("www.give.hope-mission.org", "/login");
    expect(response.status).toBe(404);
  });
});

describe.each([
  ["its own address for each organization", BARE],
  ["no address of an organization", ""],
])(
  "checkout of a person with several donor accounts, with %s (AL-2676)",
  (_zone, zone) => {
    const FUND_OF_A = "/checkout?fund_id=40000000-0000-4000-8000-00000000000a";
    const FUND_OF_B = "/checkout?fund_id=40000000-0000-4000-8000-00000000000b";

    const SITE_OF_OTHER = `${FUND_OF_A}&sourceSiteId=a1a1a1a1-0000-4000-8000-00000000000b`;

    const signInFor = (path: string) =>
      `/login?next=${encodeURIComponent(path)}`;

    const openProxy = async (giving: string) => {
      if (giving === "open") {
        stubOpenGuestGiving();
      }

      vi.resetModules();
      const { proxy: fresh } = await import("../../../../apps/donor/proxy");
      const policy = sessionCookiePolicy({ protocol: "https:", host: BARE });

      return async (path: string, headers: Record<string, string> = {}) =>
        await fresh(
          donorRequest(BARE, path, {
            headers: {
              cookie: `${policy?.name}=x; ${policy?.signalName}=x`,
              ...headers,
            },
          }),
        );
    };

    beforeEach(() => {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", zone);
    });

    it.each(["closed", "open"])(
      "opens the page for either organization's designation and names no organization to the app, while giving is %s",
      async (giving) => {
        const open = await openProxy(giving);
        signedIn([D_A, D_B]);

        for (const path of [FUND_OF_A, FUND_OF_B, SITE_OF_OTHER]) {
          const response = await open(path, {
            referer: `https://${AT_B}/`,
            [ACCOUNT]: TB,
            "x-asym-tenant": TB,
            "x-asym-assignment": D_B.id,
          });

          expect(response.status, path).toBe(200);
          expect(response.headers.get("location"), path).toBeNull();

          for (const header of [
            ACCOUNT,
            "x-asym-name-tenant",
            "x-asym-tenant",
            "x-asym-assignment",
          ]) {
            expect(forwarded(response, header), `${path} ${header}`).toBeNull();
          }
        }
      },
    );

    it.each(["closed", "open"])(
      "returns from sign-in to the gift as it was, while giving is %s",
      async (giving) => {
        const open = await openProxy(giving);
        signedIn([D_A, D_B]);
        const response = await open(signInFor(SITE_OF_OTHER));
        const target = new URL(response.headers.get("location") ?? "");
        expect(target.host).toBe(BARE);
        expect(target.pathname + target.search).toBe(SITE_OF_OTHER);
      },
    );

    it.each(["closed", "open"])(
      "opens no portal page and no other return address, while giving is %s",
      async (giving) => {
        const open = await openProxy(giving);
        signedIn([D_A, D_B]);

        for (const path of [
          "/",
          "/login",
          "/donor-dashboard",
          "/donor-dashboard/history",
          signInFor("/donor-dashboard?next=/checkout"),
        ]) {
          expect(landing(await open(path)), path).toBe("/no-access");
        }
      },
    );

    it("still refuses two donor rows of one organization, no donor row, and a failed read while giving is closed", async () => {
      const open = await openProxy("closed");
      const again = { ...D_A, id: "00000000-0000-4000-8000-000000000909" };

      for (const rows of [
        [D_A, again],
        [D_A, again, D_B],
        [],
        [{ ...D_A, role: "missionary" }],
        [{ ...D_A, role: "staff", staff_role: "development" }],
      ]) {
        signedIn(rows, [], [TA, TB]);
        expect(landing(await open(FUND_OF_A))).toBe("/no-access");
      }

      signedIn([D_A, D_B]);
      state.unavailable = "current_user_assignments";
      expect(landing(await open(FUND_OF_A))).toBe("/no-access");
    });
  },
);

describe("checkout on an organization's own address (AL-2676)", () => {
  it("is bound to that organization whatever the person holds elsewhere, and refuses a person with no account there", async () => {
    const path =
      "/checkout?fund_id=40000000-0000-4000-8000-00000000000b&sourceSiteId=a1a1a1a1-0000-4000-8000-00000000000b";

    signedIn([D_A, D_B]);
    const response = await visit(AT_A, path, { headers: { [ACCOUNT]: TB } });
    expect(response.status).toBe(200);
    expect(forwarded(response, ACCOUNT)).toBe(TA);

    signedIn([D_A, D_B]);
    expect(landing(await visit(THIRD, path))).toBe("/no-access");
  });
});
