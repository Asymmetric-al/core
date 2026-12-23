import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

export const NO_SESSION_READS = {
  clientsBuilt: 0,
  cookieReads: 0,
  getUserCalls: 0,
  rpcCalls: [],
};

interface ProxyState {
  clientsBuilt: number;
  cookieReads: number;
  getUserCalls: number;
  rpcCalls: string[];
  user: {
    id: string;
    factors?: { id: string; factor_type: string; status: string }[];
  } | null;
  listAnswer: {
    data: unknown;
    error: { code: string; message: string } | null;
  };
  assignments: unknown[];
  rpcThrows: boolean;
  refresh: boolean;
  stampKey: string;
}

export const state: ProxyState = {
  stampKey: "",
  clientsBuilt: 0,
  cookieReads: 0,
  getUserCalls: 0,
  rpcCalls: [],
  user: null,
  listAnswer: {
    data: true,
    error: null,
  },
  assignments: [],
  rpcThrows: false,
  refresh: false,
};

export function supabaseSsrModule() {
  return {
    createServerClient: (
      _url: string,
      _key: string,
      options: {
        cookies: {
          getAll: () => { name: string; value: string }[];
          setAll: (
            cookies: { name: string; value: string; options?: unknown }[],
            headers?: Record<string, string>,
          ) => void;
        };
      },
    ) => {
      state.clientsBuilt += 1;

      return {
        auth: {
          getUser: async () => {
            state.getUserCalls += 1;
            options.cookies.getAll();

            if (state.refresh) {
              options.cookies.setAll(
                [
                  {
                    name: "sb-test-auth-token",
                    value: "rotated-session",
                    options: { path: "/", sameSite: "lax" },
                  },
                ],
                {
                  "Cache-Control":
                    "private, no-cache, no-store, must-revalidate, max-age=0",
                  Expires: "0",
                  Pragma: "no-cache",
                },
              );
            }

            return { data: { user: state.user }, error: null };
          },
        },
        rpc: async (fn: string) => {
          state.rpcCalls.push(fn);

          if (fn === "current_user_assignments") {
            return { data: state.assignments, error: null };
          }

          if (fn !== "caller_is_platform_operator") {
            return { data: [], error: null };
          }

          if (state.rpcThrows) {
            throw new Error("network down");
          }

          return state.listAnswer;
        },
      };
    },
  };
}

export const OPS = "ops.example:3130";
export const TENANT = "00000000-0000-0000-0000-000000000001";
export const USER = "00000000-0000-4000-8000-0000000000a1";
export const PROTECTED_CACHE = "private, no-store, no-transform, max-age=0";

export const SESSION_CACHE =
  "private, no-cache, no-store, must-revalidate, max-age=0";

export const AREA_ONLY = [
  "cdn-cache-control",
  "vercel-cdn-cache-control",
  "referrer-policy",
] as const;

export type Mode = { name: "off" | "on"; base: string };

export const MODES: Mode[] = [
  { name: "off", base: "" },
  { name: "on", base: "/admin" },
];

export function request(
  mode: Mode,
  path: string,
  init: {
    host?: string;
    method?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const host = init.host ?? OPS;

  const req = new NextRequest(`http://${OPS}${mode.base}${path}`, {
    method: init.method ?? "GET",
    headers: { host, ...init.headers },
    ...(mode.base ? { nextConfig: { basePath: mode.base } } : undefined),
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

export function sortedHeaders(response: Response) {
  return [...response.headers.entries()].sort((a, b) => {
    const left = a.join(",");
    const right = b.join(",");

    if (left === right) {
      return 0;
    }

    return left < right ? -1 : 1;
  });
}

export async function expectSameAs(response: Response, expected: Response) {
  expect(response.status).toBe(expected.status);
  expect(sortedHeaders(response)).toEqual(sortedHeaders(expected));
  expect(await response.text()).toBe("");
}

export function expectNoAreaHeaders(response: Response) {
  for (const name of AREA_ONLY) {
    expect(response.headers.get(name), name).toBeNull();
  }
}

export function installProxyHarness() {
  beforeEach(() => {
    stubSupabasePublicEnv();
    state.clientsBuilt = 0;
    state.cookieReads = 0;
    state.getUserCalls = 0;
    state.rpcCalls = [];
    state.user = null;
    state.listAnswer = { data: true, error: null };
    state.assignments = [];
    state.rpcThrows = false;
    state.refresh = false;
    state.stampKey = randomBytes(32).toString("hex").slice(0, 32);
    vi.stubEnv("OPERATIONS_NAMES", OPS);
    vi.stubEnv("FRONT_STAMP_KEY", state.stampKey);
    vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
}

export function useMode(mode: Mode) {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
    vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
}
