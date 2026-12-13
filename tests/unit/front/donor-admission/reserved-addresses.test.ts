import { readdirSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DONOR_CODE_ROUTE_PATHS } from "../../../../apps/donor/lib/route-policy";

import {
  donorRequest,
  expectNotFoundPageRewrite,
  expectRefused,
  resetOnMode,
} from "./fixtures";

import type { Answer, Init } from "./fixtures";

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
    },
    rpc: async (fn: string) => {
      if (fn !== "current_user_assignments") {
        throw new Error(fn);
      }

      return { data: state.rows, error: null };
    },
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    state.lookupClients += 1;

    if (state.offMode) {
      throw new Error("no lookup client when the switch is off");
    }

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

const CORE_DONOR = "localhost:25160";

const donorModule = await import("../../../../apps/donor/proxy");

function routedFirstSegments(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || /^[_[]/.test(entry.name)) {
      return [];
    }

    return entry.name.startsWith("(")
      ? routedFirstSegments(path.join(dir, entry.name))
      : [entry.name];
  });
}

const ROUTED = [...new Set(routedFirstSegments("apps/donor/app"))];

const METHODS: Init[] = [
  {},
  { method: "HEAD" },
  { method: "OPTIONS" },
  {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  },
];

const NEVER_READ_AS_PAGES = [
  "/care",
  "/care/x",
  "/%63are",
  "/funds",
  "/funds/x",
  "/%66unds",
  "/projects",
  "/projects/x",
  "/%70rojects",
  "/workers",
  "/workers/x",
  "/%77orkers",
  "/Workers",
  "/WORKERS/x",
  "/%57orkers",
];

const RESERVED_ON_CORE = [
  "/web-studio/x",
  "/web-studio",
  "/invite/x",
  "/lang/en",
  "/give/monthly",
  "/Give/monthly",
  "/home/x",
  "/missionaries",
  "/missionaries/x",
  "/maplibre",
  "/sign/example",
];

const RESERVED_TRANSPORT_ON_CORE = [
  "/care.segments/_tree.segment",
  "/funds.segments/_tree.segment",
  "/projects.segments/_tree.segment",
  "/workers.segments/_tree.segment",
  "/workers.rsc",
  "/invite/x.rsc",
  "/web-studio/x.segments/_tree.segment.rsc",
];

const UNRESOLVABLE = [
  "/workers/%2fx",
  "/workers//x",
  "/about%2fmore",
  "/%ZZ",
  "/about.rsc.rsc",
  "/privacy%2ersc",
];

const CATCH_ALL_ONLY_ON_CORE = [
  "/give",
  "/donate",
  "/donate/x",
  "/about",
  "/faq",
  "/financials",
  "/ways-to-give",
  "/where-we-work",
  "/about-us",
  "/about-us/team",
  "/LOGIN",
  "/privacy/missing",
  "/help",
  "/api",
  "/auth",
  "/favicon.ico",
  "/x.json",
];

const CATCH_ALL_ONLY_TRANSPORT_ON_CORE = [
  "/about.rsc",
  "/about.segments/_tree.segment.rsc",
  "/help/not-found.rsc",
  "/help/not-found.segments/_tree.segment.rsc",
];

const THE_NOT_FOUND_ROUTE_BY_ITS_OWN_ADDRESS = [
  "/help/not-found",
  "/help/not-found/",
];

const FORGED_SCOPE = {
  "x-asym-release-id": "00000000-0000-4000-8000-0000000000a1",
  "x-asym-name-tenant": "00000000-0000-0000-0000-000000000001",
  "x-asym-tenant": "00000000-0000-0000-0000-000000000001",
  "x-asym-role-class": "staff",
  "x-asym-front-origin": "https://one.example.test",
  "x-asym-front-stamp": "v1.1.forged",
};

async function expectReservedMiss(path: string, init: Init = {}) {
  state.sessionReads = 0;
  state.lookups = [];
  state.lookupClients = 0;
  const label = `${init.method ?? "GET"} ${path}`;
  await expectRefused(
    await donorModule.proxy(donorRequest(CORE_DONOR, path, init)),
    label,
  );
  expect(state.sessionReads, `${label}: the auth proxy ran`).toBe(0);
  expect(state.lookups, `${label}: the name was looked up`).toEqual([]);
  expect(state.lookupClients, `${label}: a lookup client was made`).toBe(0);
}

async function expectApplicationNotFound(path: string) {
  for (const init of METHODS) {
    const label = `${init.method ?? "GET"} ${path}`;

    if (init.method !== undefined && init.method !== "HEAD") {
      await expectReservedMiss(path, init);
      continue;
    }

    state.sessionReads = 0;
    state.lookups = [];
    state.lookupClients = 0;
    await expectNotFoundPageRewrite(
      await donorModule.proxy(
        donorRequest(CORE_DONOR, path, { ...init, headers: FORGED_SCOPE }),
      ),
      label,
      `http://${CORE_DONOR}`,
    );
    expect(state.sessionReads, `${label}: the auth proxy ran`).toBe(0);
    expect(state.lookups, `${label}: the name was looked up`).toEqual([]);
    expect(state.lookupClients, `${label}: a lookup client was made`).toBe(0);
  }
}

async function expectNotReservedMiss(path: string) {
  const response = await donorModule.proxy(donorRequest(CORE_DONOR, path));
  expect(response.status, path).not.toBe(404);
}

beforeEach(() => {
  resetOnMode(state);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)(
  "off (switch %s): a reserved first segment no donor route serves answers 404 before the auth proxy",
  (_label, value) => {
    beforeEach(() => {
      state.offMode = true;
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "");
    });

    it.each([
      "/admin/x",
      "/admin",
      "/missionary/profile",
      "/%61dmin/x",
      ...UNRESOLVABLE,
    ])(
      "%s, a reserved path that does not resolve, for every method",
      async (path) => {
        for (const init of METHODS) {
          await expectReservedMiss(path, init);
        }
      },
    );

    it.each(RESERVED_ON_CORE)(
      "%s, a reserved name no donor route serves: GET and HEAD get the application's not-found page with no client scope header, other methods the empty 404",
      async (path) => {
        await expectApplicationNotFound(path);
      },
    );

    it.each(NEVER_READ_AS_PAGES)(
      "%s, a name the link parsers never read as a page: GET and HEAD get the application's not-found page with no client scope header, other methods the empty 404",
      async (path) => {
        await expectApplicationNotFound(path);
      },
    );

    it.each(RESERVED_TRANSPORT_ON_CORE)(
      "%s, the transport path of a reserved name, for every method",
      async (path) => {
        for (const init of METHODS) {
          await expectReservedMiss(path, init);
        }
      },
    );

    it.each(CATCH_ALL_ONLY_ON_CORE)(
      "%s, a path only the public catch-all would answer: GET and HEAD get the application's not-found page with no client scope header, other methods the empty 404",
      async (path) => {
        await expectApplicationNotFound(path);
      },
    );

    it.each(CATCH_ALL_ONLY_TRANSPORT_ON_CORE)(
      "%s, the transport path of a page only the public catch-all would answer, for every method",
      async (path) => {
        for (const init of METHODS) {
          await expectReservedMiss(path, init);
        }
      },
    );

    it.each(THE_NOT_FOUND_ROUTE_BY_ITS_OWN_ADDRESS)(
      "%s, the application's not-found route asked for by its own address, is answered as a mistyped address is",
      async (path) => {
        await expectApplicationNotFound(path);
      },
    );

    it("never refuses a path a donor route serves (guard)", async () => {
      expect(ROUTED).toEqual(
        expect.arrayContaining(["api", "auth", "checkout", "login"]),
      );

      for (const path of [
        "/",
        ...DONOR_CODE_ROUTE_PATHS,
        "/api/health",
        "/api/health/migrations",
        "/auth/callback",
        "/api/nope",
        "/auth/nope",
      ]) {
        await expectNotReservedMiss(path);
      }
    });

    it("passes guest giving's /api/checkout/config to its route (guard)", async () => {
      await expectCheckoutConfigPassed();
    });

    it.each([
      "/give.segments/_tree.segment",
      "/give.segments/_tree.segment.rsc",
      "/web-studio.segments/_tree.segment",
      "/invite.segments/_tree.segment",
      "/maplibre.segments/_tree.segment",
      "/give.rsc",
    ])(
      "%s on Core's own name, for every method, before the auth proxy",
      async (path) => {
        for (const init of METHODS) {
          state.sessionReads = 0;
          const label = `${init.method ?? "GET"} ${path}`;
          await expectRefused(
            await donorModule.proxy(donorRequest(CORE_DONOR, path, init)),
            label,
          );
          expect(state.sessionReads, `${label}: the auth proxy ran`).toBe(0);
        }
      },
    );
  },
);

async function expectCheckoutConfigPassed() {
  const response = await donorModule.proxy(
    donorRequest(CORE_DONOR, "/api/checkout/config", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: `http://${CORE_DONOR}`,
      },
      body: "{}",
    }),
  );

  expect(response.status).not.toBe(404);
  expect(response.headers.get("x-middleware-next")).toBe("1");
}

describe("on: a reserved first segment no donor route serves answers 404 before the name lookup", () => {
  it.each(UNRESOLVABLE)(
    "%s, a reserved path that does not resolve, for every method",
    async (path) => {
      for (const init of METHODS) {
        await expectReservedMiss(path, init);
      }
    },
  );

  it.each(RESERVED_ON_CORE)(
    "%s, a reserved name no donor route serves: GET and HEAD get the application's not-found page with no client scope header, other methods the empty 404",
    async (path) => {
      await expectApplicationNotFound(path);
    },
  );

  it.each(NEVER_READ_AS_PAGES)(
    "%s, a name the link parsers never read as a page: GET and HEAD get the application's not-found page with no client scope header, other methods the empty 404",
    async (path) => {
      await expectApplicationNotFound(path);
    },
  );

  it.each(RESERVED_TRANSPORT_ON_CORE)(
    "%s, the transport path of a reserved name, for every method",
    async (path) => {
      for (const init of METHODS) {
        await expectReservedMiss(path, init);
      }
    },
  );

  it.each(CATCH_ALL_ONLY_ON_CORE)(
    "%s, a path only the public catch-all would answer: GET and HEAD get the application's not-found page with no client scope header, other methods the empty 404",
    async (path) => {
      await expectApplicationNotFound(path);
    },
  );

  it.each(CATCH_ALL_ONLY_TRANSPORT_ON_CORE)(
    "%s, the transport path of a page only the public catch-all would answer, for every method",
    async (path) => {
      for (const init of METHODS) {
        await expectReservedMiss(path, init);
      }
    },
  );

  it.each(THE_NOT_FOUND_ROUTE_BY_ITS_OWN_ADDRESS)(
    "%s, the application's not-found route asked for by its own address, is answered as a mistyped address is",
    async (path) => {
      await expectApplicationNotFound(path);
    },
  );

  it("leaves /admin and /missionary to the dashboards' routing (guard)", async () => {
    for (const [path, origin] of [
      ["/admin/x", "http://localhost:25161/admin/x"],
      ["/missionary/x", "http://localhost:25162/missionary/x"],
    ] as const) {
      const response = await donorModule.proxy(donorRequest(CORE_DONOR, path));
      expect(response.headers.get("x-middleware-rewrite"), path).toBe(origin);
    }
  });

  it("never refuses a path a donor route serves (guard)", async () => {
    for (const path of [
      "/",
      ...DONOR_CODE_ROUTE_PATHS,
      "/api/health",
      "/auth/callback",
      "/api/nope",
      "/auth/nope",
    ]) {
      await expectNotReservedMiss(path);
    }
  });

  it("passes guest giving's /api/checkout/config to its route (guard)", async () => {
    await expectCheckoutConfigPassed();
  });
});
