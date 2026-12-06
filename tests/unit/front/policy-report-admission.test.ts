import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  donorRequest,
  forwarded,
  hostRow,
  resetOnMode,
  TA,
} from "./donor-admission/fixtures";
import { signFrontStamp } from "../../../packages/auth/front";

import type { Answer, Init } from "./donor-admission/fixtures";

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: [] as unknown[],
  refreshCookie: true,
  sessionReads: 0,
  lookups: [] as string[],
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
  createClient: () => {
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

const donor = await import("../../../apps/donor/proxy");
const admin = await import("../../../apps/admin/proxy");
const missionary = await import("../../../apps/missionary/proxy");

const FRONT = "localhost:25160";
const ADMIN = "localhost:25161";
const MISSIONARY = "localhost:25162";
const ACTIVE = "active.hope-mission.org";
const UNKNOWN = "www.hope-mission.org";
const OPERATIONS = "ops.example.test";
const SIGNED_IN = "44444444-4444-4444-4444-444444444444";
const COOKIES =
  "sb-example-auth-token.0=live; __Host-asym-session=live; consent=yes";

const LEGACY = {
  type: "application/csp-report",
  body: JSON.stringify({
    "csp-report": {
      "effective-directive": "img-src",
      "blocked-uri": "https://cdn.example.com/x.png",
    },
  }),
};
const BATCH = {
  type: "application/reports+json",
  body: JSON.stringify([
    {
      type: "csp-violation",
      body: { effectiveDirective: "img-src", blockedURL: "inline" },
    },
  ]),
};

function reportInit(
  origin: string | null,
  kind: typeof LEGACY,
  extra: Record<string, string> = {},
): Init {
  return {
    method: "POST",
    headers: {
      ...(origin ? { origin } : {}),
      "content-type": kind.type,
      cookie: COOKIES,
      ...extra,
    },
    body: kind.body,
  };
}

function reset(mode: "off" | "on") {
  if (mode === "on") {
    resetOnMode(state);
  } else {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    state.rows = [];
  }
  state.userId = SIGNED_IN;
  state.answer = (host) =>
    host === ACTIVE ? hostRow(TA) : { data: [], error: null };
  state.sessionReads = 0;
  state.lookups = [];
  state.lookupClients = 0;
}

function expectPassedOnAnonymously(response: Response, label: string) {
  expect(response.status, label).toBe(200);
  expect(response.headers.get("x-middleware-next"), label).toBe("1");
  expect(response.headers.get("location"), label).toBeNull();
  expect(response.headers.get("set-cookie"), label).toBeNull();
  expect(forwarded(response, "cookie"), label).toBe("consent=yes");
  expect(state.sessionReads, `${label}: a session was read`).toBe(0);
}

async function stampedReport(
  host: string,
  prefix: "/admin" | "/missionary",
  key: string,
  kind: typeof LEGACY,
) {
  const origin = `http://${FRONT}`;
  const stamp = await signFrontStamp(origin, prefix, key, Date.now(), "");
  return donorRequest(
    host,
    "/api/csp-report",
    reportInit(origin, kind, {
      "x-asym-front-origin": origin,
      "x-asym-front-stamp": stamp,
      "x-asym-front-visitor": "",
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(["off", "on"] as const)(
  "routing mode %s: a policy report needs no sign-in and reads no session",
  (mode) => {
    beforeEach(() => reset(mode));

    it.each([
      ["donor", FRONT],
      ["admin", ADMIN],
      ["missionary", MISSIONARY],
    ] as const)(
      "%s passes a same-origin report of either kind on, signed in, with its session cookies dropped",
      async (app, host) => {
        if (mode === "on" && app !== "donor") return;
        const proxy = { donor, admin, missionary }[app].proxy;
        for (const kind of [LEGACY, BATCH]) {
          state.sessionReads = 0;
          expectPassedOnAnonymously(
            await proxy(
              donorRequest(
                host,
                "/api/csp-report",
                reportInit(`http://${host}`, kind),
              ),
            ),
            `${mode} ${app} ${kind.type}`,
          );
        }
      },
    );

    it("refuses a report from another origin, or from none it can tell", async () => {
      for (const init of [
        reportInit("https://elsewhere.example.test", LEGACY),
        reportInit(null, LEGACY),
        reportInit(null, LEGACY, { "sec-fetch-site": "cross-site" }),
      ]) {
        const response = await donor.proxy(
          donorRequest(FRONT, "/api/csp-report", init),
        );
        expect(response.status, JSON.stringify(init.headers)).toBe(403);
        expect(state.sessionReads).toBe(0);
      }
    });

    it("takes the report media types on the report path only", async () => {
      for (const path of [
        "/api/profile",
        "/api/csp-report/x",
        "/api/csp%2Dreport",
      ]) {
        for (const kind of [LEGACY, BATCH]) {
          const response = await donor.proxy(
            donorRequest(FRONT, path, reportInit(`http://${FRONT}`, kind)),
          );
          expect(response.status, `${path} ${kind.type}`).toBe(415);
        }
      }
    });

    it("an organization's name passes a report on after its one name lookup, and an unknown name refuses it", async () => {
      for (const kind of [LEGACY, BATCH]) {
        state.lookups = [];
        state.sessionReads = 0;
        const response = await donor.proxy(
          donorRequest(
            ACTIVE,
            "/api/csp-report",
            reportInit(`http://${ACTIVE}`, kind),
          ),
        );
        expectPassedOnAnonymously(response, `${mode} ${ACTIVE} ${kind.type}`);
        expect(state.lookups).toEqual([ACTIVE]);
      }
      state.lookups = [];
      const refused = await donor.proxy(
        donorRequest(
          UNKNOWN,
          "/api/csp-report",
          reportInit(`http://${UNKNOWN}`, LEGACY),
        ),
      );
      expect(refused.status).toBe(404);
      expect(refused.headers.get("x-middleware-next")).toBeNull();
      expect(state.sessionReads).toBe(0);
    });

    it("Mission Control keeps a report behind a tenant address to the address rules", async () => {
      if (mode === "on") return;
      const response = await admin.proxy(
        donorRequest(
          ADMIN,
          `/${TA}/api/csp-report`,
          reportInit(`http://${ADMIN}`, LEGACY),
        ),
      );
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-next")).toBeNull();
      expect(state.sessionReads).toBe(0);
    });
  },
);

describe("routing on: the dashboards behind the front", () => {
  beforeEach(() => reset("on"));

  it.each([
    ["admin", ADMIN, "/admin"],
    ["missionary", MISSIONARY, "/missionary"],
  ] as const)(
    "%s passes a stamped report on without reading the session, and refuses an unstamped one",
    async (app, host, prefix) => {
      const key = "k".repeat(32);
      vi.stubEnv("FRONT_STAMP_KEY", key);
      const proxy = { admin, missionary }[app].proxy;
      for (const kind of [LEGACY, BATCH]) {
        state.sessionReads = 0;
        expectPassedOnAnonymously(
          await proxy(await stampedReport(host, prefix, key, kind)),
          `${app} ${kind.type}`,
        );
      }
      const unstamped = await proxy(
        donorRequest(
          host,
          "/api/csp-report",
          reportInit(`http://${host}`, LEGACY),
        ),
      );
      expect(unstamped.headers.get("x-middleware-next")).toBeNull();
      expect(unstamped.status).toBeGreaterThanOrEqual(400);
      expect(state.sessionReads).toBe(0);
    },
  );

  it("the operations address passes the operator pages' own reports on, from its own origin only", async () => {
    vi.stubEnv("FRONT_STAMP_KEY", "k".repeat(32));
    vi.stubEnv("OPERATIONS_NAMES", OPERATIONS);
    for (const kind of [LEGACY, BATCH]) {
      state.sessionReads = 0;
      const response = await admin.proxy(
        donorRequest(
          OPERATIONS,
          "/api/csp-report",
          reportInit(`http://${OPERATIONS}`, kind),
        ),
      );
      expect(response.headers.get("x-middleware-next"), kind.type).toBe("1");
      expect(forwarded(response, "cookie"), kind.type).toBe("consent=yes");
      expect(state.sessionReads, kind.type).toBe(0);
    }
    const foreign = await admin.proxy(
      donorRequest(
        OPERATIONS,
        "/api/csp-report",
        reportInit("https://elsewhere.example.test", LEGACY),
      ),
    );
    expect(foreign.status).toBe(403);
    const otherPath = await admin.proxy(
      donorRequest(
        OPERATIONS,
        "/api/profile",
        reportInit(`http://${OPERATIONS}`, LEGACY),
      ),
    );
    expect(otherPath.headers.get("x-middleware-next")).toBeNull();
  });
});
