import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionCookiePolicy } from "../../../../packages/database/session-cookie";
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
      signOut: async () => {
        state.signedOut += 1;

        return { error: null };
      },
    },
    rpc: async (fn: string, args?: { p_tenant_id?: string }) => {
      state.asked.push(fn);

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
    rpc: (fn: string, args: { p_label?: string }) => {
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

const visit = async (host: string, path: string) => {
  const policy = sessionCookiePolicy({ protocol: "https:", host });

  return await ask(host, path, {
    headers: { cookie: `${policy?.name}=x; ${policy?.signalName}=x` },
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

  it("is on the shared address alone, for a visitor signed in or not", async () => {
    for (const rows of [[], [D_A, D_B]]) {
      signedIn(rows);
      const shared = await visit(BARE, PAGE);
      expect(shared.status).toBe(200);
      expect(shared.headers.get("location")).toBeNull();
      expect(notFound(shared)).toBe(false);
      expect(notFound(await visit(AT_A, PAGE))).toBe(true);
    }
  });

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

  it("still opens the portal of a person with one account", async () => {
    signedIn([D_A]);
    const response = await visit(BARE, "/donor-dashboard");
    expect(response.status).toBe(200);
    expect(forwarded(response, ACCOUNT)).toBeNull();
  });
});

describe("while no organization has its own address", () => {
  beforeEach(() => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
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
