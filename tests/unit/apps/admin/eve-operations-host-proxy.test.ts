import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted<{
  clientsBuilt: number;
  cookieReads: number;
  getUserCalls: number;
  rpcCalls: string[];
  user: { id: string } | null;
}>(() => ({
  clientsBuilt: 0,
  cookieReads: 0,
  getUserCalls: 0,
  rpcCalls: [],
  user: null,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Eve's page and transport paths must agree on whether an operations request can construct a client or read cookies, even when getUser would return no user.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        getAll: () => { name: string; value: string }[];
      };
    },
  ) => {
    state.clientsBuilt += 1;

    return {
      auth: {
        getUser: async () => {
          state.getUserCalls += 1;
          options.cookies.getAll();

          return { data: { user: state.user }, error: null };
        },
      },
      rpc: async (fn: string) => {
        state.rpcCalls.push(fn);

        if (fn !== "caller_is_platform_operator") {
          return { data: [], error: null };
        }

        return { data: true, error: null };
      },
    };
  },
}));

const { proxy } = await import("../../../../apps/admin/proxy");

const { frontNotFound, signFrontStamp } =
  await import("../../../../packages/auth/front");

const OPS = "ops.example:3130";
const SHARED_HOST = "mc.asymmetric.al";
const TENANT = "00000000-0000-0000-0000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000a1";

type Mode = { name: "off" | "on"; base: string };

const off: Mode = { name: "off", base: "" };
const MODES: Mode[] = [off, { name: "on", base: "/admin" }];

let stampKey = "";

function request(
  mode: Mode,
  path: string,
  init: {
    host?: string;
    method?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const host = init.host ?? OPS;

  const req = new NextRequest(`http://${host}${mode.base}${path}`, {
    method: init.method ?? "GET",
    headers: { host, ...init.headers },
    ...(mode.base && { nextConfig: { basePath: mode.base } }),
  });

  const cookies = req.cookies;
  Object.defineProperty(req, "cookies", {
    configurable: true,
    get() {
      state.cookieReads += 1;

      return cookies;
    },
  });

  return req;
}

function compareHeaders(left: [string, string], right: [string, string]) {
  const a = left.join(",");
  const b = right.join(",");

  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

async function expectSameAs(response: Response, expected: Response) {
  expect(response.status).toBe(expected.status);
  expect([...response.headers.entries()].sort(compareHeaders)).toEqual(
    [...expected.headers.entries()].sort(compareHeaders),
  );
  await expect(response.text()).resolves.toBe("");
}

const noSessionReads = {
  clientsBuilt: 0,
  cookieReads: 0,
  getUserCalls: 0,
  rpcCalls: [],
};

async function responseDetails(response: Response) {
  return {
    status: response.status,
    location: response.headers.get("location"),
    body: await response.text(),
  };
}

const EVE_API = [
  "/api/admin/eve",
  "/api/admin/eve/",
  "/api/admin/eve/governance",
  "/api/admin/eve/launch-readiness",
  "/api/admin/eve/launch-readiness/operators",
  "/api/admin/eve/not-a-route-yet",
  "/api/admin/%65ve/governance",
  "/api/admin/%2565ve/governance",
];

const EVE_PAGES = [
  "/settings/eve",
  `/${TENANT}/settings/eve`,
  `/${TENANT}/settings/eve/`,
  `/${TENANT}~finance/settings/eve`,
  `/${TENANT}/settings/%65ve`,
  `/${TENANT}/settings/eve/anything`,
];

const EVE_TRANSPORT: [string, string][] = [
  ["/settings/eve.segments/_full.segment.rsc", "/settings/eve"],
  ["/settings/eve.segments/_full.segment", "/settings/eve"],
  ["/settings/eve.segments/_tree.segment.rsc", "/settings/eve"],
  [
    "/settings/eve.segments/(app)/settings/eve/__PAGE__.segment.rsc",
    "/settings/eve",
  ],
  ["/settings/eve.rsc", "/settings/eve"],
  ["/settings/eve.rsc.rsc", "/settings/eve"],
  ["/settings/eve/x.segments/_full.segment.rsc", "/settings/eve/x"],
  [
    `/${TENANT}/settings/eve.segments/_full.segment.rsc`,
    `/${TENANT}/settings/eve`,
  ],
  [`/${TENANT}/settings/eve.segments/_full.segment`, `/${TENANT}/settings/eve`],
  [`/${TENANT}/settings/eve.rsc`, `/${TENANT}/settings/eve`],
  [
    `/${TENANT}~finance/settings/eve.segments/_full.segment.rsc`,
    `/${TENANT}~finance/settings/eve`,
  ],
  [`/${TENANT}~finance/settings/eve.rsc`, `/${TENANT}~finance/settings/eve`],
  [
    `/${TENANT}/settings/%65ve.segments/_full.segment.rsc`,
    `/${TENANT}/settings/eve`,
  ],
  [
    `/${TENANT}/settings/eve%2Esegments/_full.segment.rsc`,
    `/${TENANT}/settings/eve`,
  ],
  [`/${TENANT}/settings/eve%2Ersc`, `/${TENANT}/settings/eve`],
  ["/api/admin/eve.rsc", "/api/admin/eve"],
  ["/api/admin/eve.segments/_full.segment.rsc", "/api/admin/eve"],
];

const EVE_TRANSPORT_PATHS = EVE_TRANSPORT.map(([path]) => path);

const OFF_OPERATIONS_HOSTS = [
  SHARED_HOST,
  "127.0.0.1:3130",
  "localhost:3130",
  "ops.asymmetric.al:3130",
];

const lookup = vi.fn<typeof fetch>(async () => {
  throw new Error("Eve host admission attempted a remote lookup");
});

beforeEach(() => {
  vi.stubGlobal("fetch", lookup);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  state.clientsBuilt = 0;
  state.cookieReads = 0;
  state.getUserCalls = 0;
  state.rpcCalls = [];
  state.user = null;
  stampKey = randomBytes(32).toString("hex").slice(0, 32);
  vi.stubEnv("OPERATIONS_NAMES", OPS);
  vi.stubEnv("FRONT_STAMP_KEY", stampKey);
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  if (lookup.mock.calls.length > 0) {
    throw new Error("Eve must decide the operations host locally");
  }
});

describe.each(MODES)(
  "AL-2910 close-out: Eve answers only on the operations host (ADR-0241 decision 1), switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockReturnValue(undefined);
    });

    it.each([...EVE_API, ...EVE_PAGES, ...EVE_TRANSPORT_PATHS])(
      "refuses %s when the front stamped it for an organization's name, before any session read",
      async (path) => {
        state.user = { id: USER };
        const origin = `https://${SHARED_HOST}`;
        const stamp = await signFrontStamp(origin, "/admin", stampKey);
        await expectSameAs(
          await proxy(
            request(mode, path, {
              headers: {
                "x-asym-front-origin": origin,
                "x-asym-front-stamp": stamp,
              },
            }),
          ),
          frontNotFound(),
        );
        expect(state).toMatchObject(noSessionReads);
      },
    );

    it.each([
      ["/api/admin/eve/governance", "/api/admin/funds"],
      ["/api/admin/eve/launch-readiness/operators", "/api/admin/funds/x"],
      [`/${TENANT}/settings/eve`, `/${TENANT}/settings/organization`],
      ["/settings/eve", "/settings/organization"],
    ])(
      "answers %s on the operations host as it answers the staff path %s there",
      async (eve, sibling) => {
        for (const user of [null, { id: USER }]) {
          state.user = user;

          const expected = await responseDetails(
            await proxy(request(mode, sibling)),
          );

          const actual = await responseDetails(await proxy(request(mode, eve)));
          expect(actual.status).toBe(expected.status);
          expect(actual.body === "").toBe(expected.body === "");
          expect(actual.location === null).toBe(expected.location === null);
        }
      },
    );

    it.each(EVE_TRANSPORT)(
      "AL-2910 carry item 1: refuses the transport form %s off the operations host as its page %s is refused, before any session read",
      async (transport, page) => {
        for (const host of OFF_OPERATIONS_HOSTS) {
          for (const user of [null, { id: USER }]) {
            state.user = user;
            const expected = await proxy(request(mode, page, { host }));
            expect(expected.status, host).not.toBe(200);
            expect(state).toMatchObject(noSessionReads);
            await expectSameAs(
              await proxy(request(mode, transport, { host })),
              expected,
            );
            expect(state).toMatchObject(noSessionReads);
          }
        }
      },
    );

    it.each(EVE_TRANSPORT)(
      "AL-2910 carry item 1: answers the transport form %s on the operations host as its page %s",
      async (transport, page) => {
        for (const user of [null, { id: USER }]) {
          state.user = user;

          const expected = await responseDetails(
            await proxy(request(mode, page)),
          );

          const actual = await responseDetails(
            await proxy(request(mode, transport)),
          );

          expect(actual.status).toBe(expected.status);
          expect(actual.location === null).toBe(expected.location === null);
        }
      },
    );
  },
);

describe("AL-2910 close-out: Eve on an organization's own host while the routing switch is off", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    vi.spyOn(console, "error").mockReturnValue(undefined);
  });

  it("forwards an operations-host Eve API request to its handler", async () => {
    state.user = { id: USER };

    const response = await proxy(request(off, "/api/admin/eve/governance"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each([...EVE_API, ...EVE_PAGES, ...EVE_TRANSPORT_PATHS])(
    "refuses %s on a host that is not on the operations list with frontNotFound(), before any session read",
    async (path) => {
      for (const host of OFF_OPERATIONS_HOSTS) {
        state.user = { id: USER };
        await expectSameAs(
          await proxy(request(off, path, { host })),
          frontNotFound(),
        );
      }

      expect(state).toMatchObject(noSessionReads);
    },
  );

  it("refuses an operations host whose x-forwarded-host names another host", async () => {
    await expectSameAs(
      await proxy(
        request(off, "/api/admin/eve/governance", {
          headers: { "x-forwarded-host": SHARED_HOST },
        }),
      ),
      frontNotFound(),
    );
    expect(state).toMatchObject(noSessionReads);
  });

  it.each([...EVE_API, ...EVE_PAGES, ...EVE_TRANSPORT_PATHS])(
    "refuses %s on every host while OPERATIONS_NAMES is unset, before any session read",
    async (path) => {
      vi.stubEnv("OPERATIONS_NAMES", "");

      for (const host of [SHARED_HOST, "127.0.0.1:3130"]) {
        state.user = { id: USER };
        await expectSameAs(
          await proxy(request(off, path, { host })),
          frontNotFound(),
        );
      }

      expect(state).toMatchObject(noSessionReads);
    },
  );

  it("answers the paths beside Eve on the shared host as on the operations host", async () => {
    for (const path of [
      "/api/admin/evening",
      "/api/admin/eves/governance",
      "/api/admin/funds",
      `/${TENANT}/settings/everyone`,
      `/${TENANT}/settings/organization`,
      `/${TENANT}/settings/everyone.segments/_full.segment.rsc`,
      `/${TENANT}/settings/everyone.rsc`,
      "/settings/organization.segments/eve.segment.rsc",
      "/api/admin/evening.rsc",
    ]) {
      for (const user of [null, { id: USER }]) {
        state.user = user;

        const onOperations = await responseDetails(
          await proxy(request(off, path)),
        );

        const onShared = await responseDetails(
          await proxy(request(off, path, { host: SHARED_HOST })),
        );

        expect(onShared.status, path).toBe(onOperations.status);
        expect(onShared.status, path).not.toBe(404);
      }
    }
  });
});
