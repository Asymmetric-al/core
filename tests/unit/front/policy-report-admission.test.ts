import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  donorRequest,
  forwarded,
  hostRow,
  resetOnMode,
  TA,
} from "./donor-admission/fixtures";
import { POLICY_REPORT_MAX_BYTES } from "../../../packages/api/src/security/policy-report";
import { signFrontStamp } from "../../../packages/auth/front";
import { POLICY_REPORT_PATH } from "../../../packages/auth/policy-report";

import type { AdmissionState, Init } from "./donor-admission/fixtures";

const state = vi.hoisted<AdmissionState>(() => ({
  userId: null,
  rows: [],
  refreshCookie: true,
  sessionReads: 0,
  lookups: [],
  lookupClients: 0,
  offMode: false,
  answer: () => ({ data: [], error: null }),
}));

beforeEach(() => stubSupabasePublicEnv());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Policy reports must avoid session reads while adjacent staff requests can check assignments and expiry. Those calls must be observable without an Auth service.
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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Report admission counts lookup clients as well as host RPCs to distinguish early origin and media refusals from a name-service decision.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    state.lookupClients += 1;

    return {
      rpc: (fn: string, args: { p_host: string }) => {
        if (fn !== "resolve_verified_host") {
          throw new Error(fn);
        }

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

const routes = {
  donor: await import("../../../apps/donor/app/api/csp-report/route"),
  admin: await import("../../../apps/admin/app/api/csp-report/route"),
  missionary: await import("../../../apps/missionary/app/api/csp-report/route"),
};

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
      ...(origin ? { origin } : undefined),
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

const STAMP_KEY = "k".repeat(32);

type Entry = {
  label: string;
  app: keyof typeof routes;
  own: string;
  send: (path: string, init: Init) => Promise<Response>;
};

async function stamped(
  host: string,
  prefix: "/admin" | "/missionary",
  path: string,
  init: Init,
) {
  const origin = `http://${FRONT}`;
  const stamp = await signFrontStamp(origin, prefix, STAMP_KEY, Date.now(), "");

  return donorRequest(host, path, {
    ...init,
    headers: {
      ...init.headers,
      "x-asym-front-origin": origin,
      "x-asym-front-stamp": stamp,
      "x-asym-front-visitor": "",
    },
  });
}

function entries(mode: "off" | "on"): Entry[] {
  const shared: Entry[] = [
    {
      label: "donor",
      app: "donor",
      own: `http://${FRONT}`,
      send: (path, init) => donor.proxy(donorRequest(FRONT, path, init)),
    },
    {
      label: "an organization's name",
      app: "donor",
      own: `http://${ACTIVE}`,
      send: (path, init) => donor.proxy(donorRequest(ACTIVE, path, init)),
    },
  ];

  if (mode === "off") {
    return [
      ...shared,
      {
        label: "admin",
        app: "admin",
        own: `http://${ADMIN}`,
        send: (path, init) => admin.proxy(donorRequest(ADMIN, path, init)),
      },
      {
        label: "missionary",
        app: "missionary",
        own: `http://${MISSIONARY}`,
        send: (path, init) =>
          missionary.proxy(donorRequest(MISSIONARY, path, init)),
      },
    ];
  }

  return [
    ...shared,
    {
      label: "admin behind the front",
      app: "admin",
      own: `http://${FRONT}`,
      send: async (path, init) =>
        await admin.proxy(await stamped(ADMIN, "/admin", path, init)),
    },
    {
      label: "missionary behind the front",
      app: "missionary",
      own: `http://${FRONT}`,
      send: async (path, init) =>
        await missionary.proxy(
          await stamped(MISSIONARY, "/missionary", path, init),
        ),
    },
    {
      label: "the operations address",
      app: "admin",
      own: `http://${OPERATIONS}`,
      send: (path, init) => admin.proxy(donorRequest(OPERATIONS, path, init)),
    },
  ];
}

function report(
  headers: Record<string, string>,
  method = "POST",
  body: Init["body"] = LEGACY.body,
): Init {
  return {
    method,
    headers: { "content-type": LEGACY.type, ...headers },
    body: method === "GET" || method === "HEAD" ? undefined : body,
  };
}

async function expectEmptyRefusal(
  response: Response,
  status: number,
  label: string,
) {
  expect(response.status, label).toBe(status);
  expect(response.headers.get("x-middleware-next"), label).toBeNull();
  expect(response.headers.get("cache-control"), label).toBe("no-store");
  await expect(response.text(), label).resolves.toBe("");
  expect(state.sessionReads, `${label}: a session was read`).toBe(0);
}

function forwardedHeaders(response: Response): Headers {
  const headers = new Headers();

  for (const name of (
    response.headers.get("x-middleware-override-headers") ?? ""
  ).split(",")) {
    const value = forwarded(response, name);

    if (name && value !== null) {
      headers.set(name, value);
    }
  }

  return headers;
}

function failingBody() {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{"));
    },
    pull(controller) {
      controller.error(new Error("connection reset"));
    },
  });
}

describe.each(["off", "on"] as const)(
  "routing mode %s: the report route is admitted as exactly itself (AL-2671 N6 part 3b, fix round)",
  (mode) => {
    beforeEach(() => {
      reset(mode);

      if (mode === "off") {
        return;
      }

      vi.stubEnv("FRONT_STAMP_KEY", STAMP_KEY);
      vi.stubEnv("OPERATIONS_NAMES", OPERATIONS);
    });

    it("passes on what a browser's report carries: its own Origin, Origin null from a no-referrer page or none with Sec-Fetch-Site same-origin, or its own Referer", async () => {
      for (const entry of entries(mode)) {
        const cases: Record<string, string>[] = [
          { origin: entry.own, cookie: COOKIES },
          { origin: "null", "sec-fetch-site": "same-origin", cookie: COOKIES },
          { "sec-fetch-site": "same-origin", cookie: COOKIES },
          { referer: `${entry.own}/checkout`, cookie: COOKIES },
        ];

        for (const headers of cases) {
          state.sessionReads = 0;
          const label = `${mode} ${entry.label} ${JSON.stringify(headers)}`;

          const response = await entry.send(
            POLICY_REPORT_PATH,
            report(headers),
          );

          expect(response.headers.get("x-middleware-next"), label).toBe("1");
          expect(forwarded(response, "cookie"), label).toBe("consent=yes");
          expect(state.sessionReads, label).toBe(0);
        }
      }
    });

    it("refuses with no body a report with no positive evidence of its own origin: a bearer and no cookie, nothing, Origin null alone, a foreign or cross-site one", async () => {
      for (const entry of entries(mode)) {
        const cases: Record<string, string>[] = [
          { authorization: "Bearer any-token" },
          {},
          { origin: "null" },
          { origin: "null", "sec-fetch-site": "cross-site" },
          { origin: "https://elsewhere.example.test", cookie: COOKIES },
          { "sec-fetch-site": "same-site", cookie: COOKIES },
          { referer: "https://elsewhere.example.test/x", cookie: COOKIES },
        ];

        for (const headers of cases) {
          state.sessionReads = 0;

          const response = await entry.send(
            POLICY_REPORT_PATH,
            report(headers),
          );

          await expectEmptyRefusal(
            response,
            403,
            `${mode} ${entry.label} ${JSON.stringify(headers)}`,
          );
          expect(response.headers.get("location"), entry.label).toBeNull();
        }
      }
    });

    it("takes a report by POST only, and refuses another method with no body", async () => {
      for (const entry of entries(mode)) {
        for (const method of ["GET", "HEAD", "PUT", "DELETE"]) {
          state.sessionReads = 0;
          const label = `${mode} ${entry.label} ${method}`;

          const response = await entry.send(
            POLICY_REPORT_PATH,
            report({ origin: entry.own, cookie: COOKIES }, method),
          );

          await expectEmptyRefusal(response, 405, label);
          expect(response.headers.get("allow"), label).toBe("POST");
        }
      }
    });

    it("refuses another media type with no body", async () => {
      for (const entry of entries(mode)) {
        for (const type of [
          "text/plain",
          "application/json",
          "multipart/form-data; boundary=x",
        ]) {
          state.sessionReads = 0;

          const response = await entry.send(
            POLICY_REPORT_PATH,
            report({
              origin: entry.own,
              cookie: COOKIES,
              "content-type": type,
            }),
          );

          await expectEmptyRefusal(
            response,
            415,
            `${mode} ${entry.label} ${type}`,
          );
          expect(response.headers.get("location"), entry.label).toBeNull();
        }
      }
    });

    it("admits the report path only as itself, not by another spelling of it", async () => {
      for (const host of [FRONT, ACTIVE]) {
        for (const path of [
          "/api/csp-report/",
          "/api/csp%2Dreport",
          "/api/%63sp-report",
          "/api/CSP-report",
        ]) {
          const label = `${mode} ${host} ${path}`;

          const response = await donor.proxy(
            donorRequest(
              host,
              path,
              report({ origin: `http://${host}`, cookie: COOKIES }),
            ),
          );

          expect(response.headers.get("x-middleware-next"), label).toBeNull();
          expect(response.status, label).toBeGreaterThanOrEqual(400);
        }
      }
    });

    it("answers a report over the limit, or one whose body cannot be read, with no body: the proxy passes it on and the route gets what the proxy forwards", async () => {
      for (const entry of entries(mode)) {
        for (const [status, body] of [
          [413, () => "x".repeat(POLICY_REPORT_MAX_BYTES + 1)],
          [400, failingBody],
        ] as const) {
          const label = `${mode} ${entry.label} ${status}`;

          const passed = await entry.send(
            POLICY_REPORT_PATH,
            report({ origin: entry.own, cookie: COOKIES }, "POST", body()),
          );

          expectPassedOnAnonymously(passed, label);
          const handed = forwardedHeaders(passed);
          expect(handed.get("content-type"), label).toBe(LEGACY.type);
          expect(handed.get("cookie"), label).toBe("consent=yes");

          const init: RequestInit & { duplex: "half" } = {
            method: "POST",
            headers: handed,
            body: body(),
            duplex: "half",
          };

          const answered = await routes[entry.app].POST(
            new Request(`${entry.own}${POLICY_REPORT_PATH}`, init),
          );

          expect(answered.status, label).toBe(status);
          expect(answered.headers.get("cache-control"), label).toBe("no-store");
          await expect(answered.text(), label).resolves.toBe("");
        }
      }
    });
  },
);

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
        if (mode === "on" && app !== "donor") {
          return;
        }

        const proxy = { donor, admin, missionary }[app].proxy;

        for (const kind of [LEGACY, BATCH]) {
          state.sessionReads = 0;

          const response = await proxy(
            donorRequest(
              host,
              "/api/csp-report",
              reportInit(`http://${host}`, kind),
            ),
          );

          expectPassedOnAnonymously(response, `${mode} ${app} ${kind.type}`);
          expect(response.headers.get("x-middleware-rewrite"), app).toBeNull();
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
      if (mode === "on") {
        return;
      }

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
