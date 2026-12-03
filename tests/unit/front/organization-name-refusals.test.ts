import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  donorRequest,
  expectRefused,
  forwarded,
  hostRow,
  resetOnMode,
  TA,
} from "./donor-admission/fixtures";
import { signFrontStamp } from "../../../packages/auth/front";

import type { Answer, Init } from "./donor-admission/fixtures";

// N5 part 2 invariant 2 and section 4 tests 1-2 (AL-2671): every name that
// is not Core's own refuses sign-in, callbacks, session routes and signed-in
// pages with 404, no-store and no cookie, before any rewrite, redirect,
// lookup or session read; public pages stay anonymous.

vi.hoisted(() => {
  // Guest giving open, as on a live website (read when the proxy loads).
  process.env.GUEST_GIVING_ENABLED = "true";
  process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = "pk_test_51giving";
});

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

const UNKNOWN = "www.hope-mission.org";
const CLAIMED = "claimed.hope-mission.org";
const READY = "ready.hope-mission.org";
const ACTIVE = "active.hope-mission.org";
const FOREIGN_PREVIEW = "someone-else.vercel.app";
const SEEDED = "hope.localhost:25160";

const ROWS: Record<string, Answer> = {
  [CLAIMED]: hostRow(TA, { state: "claimed" }),
  [READY]: hostRow(TA, { state: "ready" }),
  [ACTIVE]: hostRow(TA),
  [SEEDED]: hostRow(TA),
};

const ORGANIZATION_NAMES = [
  UNKNOWN,
  CLAIMED,
  READY,
  ACTIVE,
  FOREIGN_PREVIEW,
  SEEDED,
];

const EXPIRED_SESSION_COOKIES = [
  "sb-example-auth-token.0=expired",
  "sb-example-auth-token.1=expired",
  "__Host-asym-session=expired",
  "__Host-asym-session.0=expired",
  "asym-session=expired",
  "asym-session-code-verifier=v",
  "consent=yes",
].join("; ");

const JSON_POST: Init = {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: "{}",
};

// Every protected class of section 3, invariant 2, with the forms a browser
// or the framework can send.
const DONOR_PROTECTED: Array<[string, Init]> = [
  ["/login", {}],
  ["/login?next=%2Fdonor-dashboard", {}],
  ["/login", { headers: { rsc: "1" } }],
  ["/login.rsc", {}],
  ["/register", {}],
  ["/forgot-password", {}],
  ["/forgot-password/reset", {}],
  ["/forgot-password/callback?code=abc", {}],
  ["/auth/callback?code=abc", {}],
  ["/auth/link/abcdef", {}],
  ["/auth/link/abcdef", { method: "POST", body: "x=1" }],
  ["/invite/abcdef", {}],
  ["/api/auth/sign-in", JSON_POST],
  ["/api/auth/session", {}],
  ["/api/auth/demo-account", JSON_POST],
  ["/api/auth/password", JSON_POST],
  ["/api/auth/signout", JSON_POST],
  ["/api/auth/other-sessions", JSON_POST],
  ["/api/auth/recovery", JSON_POST],
  ["/api/auth/registration", JSON_POST],
  ["/api/auth/email-change", JSON_POST],
  ["/api/admin/staff-session/password", JSON_POST],
  ["/api/profile", {}],
  ["/api/donor/portal", {}],
  ["/donor-dashboard", {}],
  ["/donor-dashboard/giving", { headers: { rsc: "1" } }],
  ["/donor-dashboard.segments/_tree.segment.rsc", {}],
  ["/donor%2Ddashboard", {}],
  ["/%6cogin", {}],
  ["/choose-organization", {}],
  ["/no-access", {}],
  ["/operator", {}],
  ["/web-studio", {}],
  ["/web-studio/api/pages", {}],
  ["/admin", {}],
  ["/admin/login", {}],
  ["/admin/auth/callback?code=abc", {}],
  ["/admin/forgot-password/callback?code=abc", {}],
  ["/admin/api/admin/staff-session/password", JSON_POST],
  ["/admin/settings/sites", {}],
  ["/missionary", {}],
  ["/missionary/login", {}],
  ["/missionary/auth/callback?code=abc", {}],
];

const DASHBOARD_PROTECTED: Array<[string, Init]> = [
  ["/", {}],
  ["/login", {}],
  ["/register", {}],
  ["/forgot-password", {}],
  ["/forgot-password/callback?code=abc", {}],
  ["/auth/callback?code=abc", {}],
  ["/invite/abcdef", {}],
  ["/auth/link/abcdef", {}],
  ["/api/auth/sign-in", JSON_POST],
  ["/api/auth/session", {}],
  ["/api/admin/staff-session/password", JSON_POST],
  ["/settings/sites", {}],
  ["/settings/sites", { headers: { rsc: "1" } }],
  ["/web-studio", {}],
  ["/no-access", {}],
  ["/operator", {}],
];

function reset(mode: "off" | "on") {
  if (mode === "on") {
    resetOnMode(state);
  } else {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    state.userId = null;
    state.rows = [];
    state.refreshCookie = true;
  }
  state.answer = (host) => ROWS[host] ?? { data: [], error: null };
  state.sessionReads = 0;
  state.lookups = [];
  state.lookupClients = 0;
}

function withCookies(init: Init): Init {
  return {
    ...init,
    headers: { cookie: EXPIRED_SESSION_COOKIES, ...(init.headers ?? {}) },
  };
}

async function expectRefusedFirst(
  response: Response,
  label: string,
): Promise<void> {
  await expectRefused(response, label);
  expect(state.sessionReads, `${label}: a session was read`).toBe(0);
  expect(state.lookups, `${label}: the name was looked up`).toEqual([]);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(["off", "on"] as const)(
  "routing mode %s: the five refusals on an organization's name",
  (mode) => {
    beforeEach(() => reset(mode));

    it.each(ORGANIZATION_NAMES)(
      "the donor app refuses every protected class on %s, signed in or not",
      async (host) => {
        for (const signedIn of [false, true]) {
          state.userId = signedIn
            ? "44444444-4444-4444-4444-444444444444"
            : null;
          for (const [path, init] of DONOR_PROTECTED) {
            state.sessionReads = 0;
            state.lookups = [];
            await expectRefusedFirst(
              await donor.proxy(donorRequest(host, path, withCookies(init))),
              `${mode} donor ${host} ${init.method ?? "GET"} ${path} signedIn=${signedIn}`,
            );
          }
        }
      },
    );

    it.each(ORGANIZATION_NAMES)(
      "Mission Control and the workspace answer nothing on %s",
      async (host) => {
        for (const [path, init] of DASHBOARD_PROTECTED) {
          for (const [name, app] of [
            ["admin", admin],
            ["missionary", missionary],
          ] as const) {
            state.sessionReads = 0;
            state.lookups = [];
            await expectRefusedFirst(
              await app.proxy(donorRequest(host, path, withCookies(init))),
              `${mode} ${name} ${host} ${path}`,
            );
          }
        }
      },
    );

    it("inactive names refuse /api/playwright-ready before its exemption", async () => {
      for (const host of [UNKNOWN, CLAIMED, READY]) {
        state.lookups = [];
        const response = await donor.proxy(
          donorRequest(host, "/api/playwright-ready"),
        );
        await expectRefused(response, `${mode} ${host} playwright-ready`);
        expect(state.sessionReads).toBe(0);
      }
    });

    it("public pages, media, guest checkout and intake on an active name read no session and set no session cookie", async () => {
      for (const [path, init] of [
        ["/privacy", {}],
        ["/about-us", {}],
        ["/about-us", { headers: { rsc: "1" } }],
        ["/api/media/00000000-0000-4000-8000-000000000001", {}],
        ["/checkout?fund_id=00000000-0000-4000-8000-000000000002", {}],
        ["/api/checkout/config", {}],
        [
          "/api/donate",
          {
            ...JSON_POST,
            headers: { ...JSON_POST.headers, origin: `http://${ACTIVE}` },
          },
        ],
      ] as Array<[string, Init]>) {
        state.sessionReads = 0;
        const response = await donor.proxy(
          donorRequest(ACTIVE, path, withCookies(init)),
        );
        const label = `${mode} ${init.method ?? "GET"} ${path}`;
        expect(response.status, label).toBe(200);
        expect(response.headers.get("x-middleware-next"), label).toBe("1");
        expect(response.headers.get("set-cookie"), label).toBeNull();
        expect(state.sessionReads, `${label}: getUser ran`).toBe(0);
        const cookie = forwarded(response, "cookie") ?? "";
        expect(cookie, label).toBe("consent=yes");
      }
    });

    it("a front stamp naming an organization's name admits nothing", async () => {
      const key = "k".repeat(32);
      vi.stubEnv("FRONT_STAMP_KEY", key);
      for (const origin of [`https://${ACTIVE}`, `https://${READY}`]) {
        for (const [name, app, prefix] of [
          ["admin", admin, "/admin"],
          ["missionary", missionary, "/missionary"],
        ] as const) {
          state.sessionReads = 0;
          state.lookups = [];
          const stamp = await signFrontStamp(
            origin,
            prefix,
            key,
            Date.now(),
            "",
          );
          const response = await app.proxy(
            donorRequest("localhost:25161", "/login", {
              headers: {
                "x-asym-front-origin": origin,
                "x-asym-front-stamp": stamp,
                "x-asym-front-visitor": "",
                cookie: EXPIRED_SESSION_COOKIES,
              },
            }),
          );
          if (mode === "on") {
            await expectRefusedFirst(response, `${mode} ${name} ${origin}`);
          } else {
            // With the switch off the stamp means nothing and the app's own
            // name (Core development here) decides.
            expect(response.status, `${name} ${origin}`).not.toBe(500);
          }
        }
      }
    });
  },
);

describe("change 5: the proof prompt has no organization's name to appear on", () => {
  it.each(["off", "on"] as const)(
    "routing %s: Mission Control's layout and the proof route are refused on an active organization's name",
    async (mode) => {
      reset(mode);
      for (const path of ["/", "/api/admin/staff-session/password"]) {
        await expectRefusedFirst(
          await admin.proxy(
            donorRequest(ACTIVE, path, mode === "on" ? {} : JSON_POST),
          ),
          `${mode} admin ${path}`,
        );
      }
      await expectRefusedFirst(
        await donor.proxy(donorRequest(ACTIVE, "/admin")),
        `${mode} front /admin`,
      );
    },
  );
});
