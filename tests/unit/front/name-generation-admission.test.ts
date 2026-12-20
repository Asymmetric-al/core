import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import {
  assert,
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { resetFrontConfigLogForTests } from "../../../packages/auth/front";

const NAME_GEN = "x-asym-name-generation";
const CLAIM = "x-asym-scope-generation";

const network = vi.hoisted(() => {
  const reached: string[] = [];

  const fetchSpy = vi.fn(async (input: unknown) => {
    reached.push(String(input));
    throw new Error("a test reached the network");
  });

  vi.stubGlobal("fetch", fetchSpy);

  return { reached, fetchSpy };
});

const adminModule = await import("../../../apps/admin/proxy");
const missionaryModule = await import("../../../apps/missionary/proxy");

const ADMIN_INTERNAL = "http://localhost:25361";
const MISSIONARY_INTERNAL = "http://localhost:25362";

type App = "admin" | "missionary";

let keys: Record<App, string>;

function freshKey() {
  return randomBytes(32).toString("hex").slice(0, 32);
}

function internalOf(app: App) {
  return app === "admin" ? ADMIN_INTERNAL : MISSIONARY_INTERNAL;
}

function proxyOf(app: App) {
  return app === "admin" ? adminModule.proxy : missionaryModule.proxy;
}

function selectApp(app: App) {
  vi.stubEnv("CORE_APP_BASE_PATH", `/${app}`);
  vi.stubEnv("FRONT_STAMP_KEY", keys[app]);
}

function forwarded(response: Response, name: string) {
  return response.headers.get(`x-middleware-request-${name}`);
}

beforeEach(() => {
  stubSupabasePublicEnv();
  resetFrontConfigLogForTests();
  keys = { admin: freshKey(), missionary: freshKey() };
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
  selectApp("admin");
  vi.stubGlobal("fetch", network.fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
  assert.deepStrictEqual(network.reached.splice(0), []);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const CLIENT = { [NAME_GEN]: "6", [CLAIM]: "6" };

describe.each([
  ["unset", undefined],
  ["0", "0"],
] as const)(
  "off (switch %s): the proxies set no generation",
  (_label, value) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);
      vi.stubEnv("CORE_APP_BASE_PATH", "");
    });

    it.each(["admin", "missionary"] as const)(
      "%s: no lookup, no trusted generation, and a client's copy of it is removed",
      async (app) => {
        for (const path of ["/login", "/api/x"]) {
          const request = new NextRequest(`${internalOf(app)}${path}`, {
            headers: CLIENT,
          });

          const response = await proxyOf(app)(request);
          expect(forwarded(response, NAME_GEN), path).toBeNull();
          expect(forwarded(response, CLAIM), path).toBe(
            path === "/api/x" ? "6" : null,
          );
        }

        expect(network.fetchSpy).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["admin", "/mc"],
      ["missionary", "/ministry-updates"],
    ] as const)(
      "%s %s: the proxy answers no configuration redirect (guard)",
      async (app, path) => {
        const response = await proxyOf(app)(
          new NextRequest(`${internalOf(app)}${path}`),
        );

        expect(response.status).not.toBe(308);
        expect(response.headers.get("location") ?? "").not.toMatch(/\/feed$/);
        expect(
          new URL(response.headers.get("location") ?? "http://x/").pathname,
        ).not.toBe("/");
      },
    );
  },
);
