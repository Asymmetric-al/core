import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import {
  donorRequest,
  expectRefused,
  forwarded,
  HOME_A,
  HOME_B,
  hostRow,
  NAME,
  resetOnMode,
  TA,
  TB,
} from "./fixtures";

import type { Answer } from "./fixtures";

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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The host refusal cases count getUser calls because an empty real session could conceal an unnecessary read before dashboard handoff.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        setAll: (
          cookies: { name: string; value: string }[],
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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The same host must be looked up afresh on each request, including when the first answer is unavailable. Control the RPC sequence without a name database.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    if (state.offMode) {
      throw new Error("no lookup client when the switch is off");
    }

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

const donorModule = await import("../../../../apps/donor/proxy");

beforeEach(() => {
  stubSupabasePublicEnv();
  resetOnMode(state);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("on: host handling, lookup unavailability, dashboard handoff and no cross-request cache", () => {
  it("refuses absent or blank host with 404 no-store and zero lookups", async () => {
    for (const host of [null, "", "   "]) {
      state.lookups = [];
      state.lookupClients = 0;
      state.sessionReads = 0;
      await expectRefused(
        await donorModule.proxy(donorRequest(host, "/")),
        `host=${String(host)}`,
      );
      expect(state.lookups).toEqual([]);
      expect(state.lookupClients).toBe(0);
      expect(state.sessionReads).toBe(0);
    }
  });

  it("returns 503 no-store with empty body on public paths when lookup is unavailable", async () => {
    state.answer = () => ({ data: null, error: { message: "down" } });

    for (const path of ["/privacy", "/help/about"]) {
      state.sessionReads = 0;
      await expectRefused(
        await donorModule.proxy(donorRequest(HOME_A, path)),
        path,
        503,
      );
      expect(state.sessionReads, path).toBe(0);
    }
  });

  it("refuses session paths with 404 before the lookup, even while it is unavailable", async () => {
    state.answer = () => ({ data: null, error: { message: "down" } });

    for (const path of ["/login", "/donor-dashboard", "/api/profile"]) {
      state.lookups = [];
      state.sessionReads = 0;
      await expectRefused(
        await donorModule.proxy(donorRequest(HOME_A, path)),
        path,
      );
      expect(state.lookups, path).toEqual([]);
      expect(state.sessionReads, path).toBe(0);
    }
  });

  it("asks for the host header only, never x-forwarded-host or request.url", async () => {
    const req = new NextRequest("http://url-host.localhost:9999/privacy", {
      headers: {
        host: HOME_A,
        "x-forwarded-host": HOME_B,
      },
    });

    const res = await donorModule.proxy(req);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(forwarded(res, NAME)).toBe(TA);
    expect(forwarded(res, "x-forwarded-host")).toBeNull();
    expect(state.lookups).toEqual([HOME_A]);
  });

  it("routes /admin/... and /missionary/... through routeToDashboard on Core's name, with no lookup", async () => {
    for (const [path, upstream] of [
      ["/admin/donors", "http://localhost:25161/admin/donors"],
      ["/missionary/donors", "http://localhost:25162/missionary/donors"],
    ] as const) {
      state.lookups = [];
      state.lookupClients = 0;

      const res = await donorModule.proxy(
        donorRequest("localhost:25160", path),
      );

      expect(res.headers.get("x-middleware-rewrite"), path).toBe(upstream);
      expect(state.lookups, path).toEqual([]);

      const refused = await donorModule.proxy(donorRequest(HOME_A, path));
      await expectRefused(refused, `${HOME_A} ${path}`);
      expect(refused.headers.get("x-middleware-rewrite"), path).toBeNull();
      expect(state.lookups, path).toEqual([]);
    }
  });

  it("remembers nothing across requests: one lookup each, second request takes B", async () => {
    const flipping = "flip.localhost:25160";
    state.answer = (_host, n) => (n === 1 ? hostRow(TA) : hostRow(TB));

    const first = await donorModule.proxy(donorRequest(flipping, "/privacy"));
    expect(first.headers.get("x-middleware-next")).toBe("1");
    expect(forwarded(first, NAME)).toBe(TA);
    expect(state.lookups).toEqual([flipping]);

    const second = await donorModule.proxy(donorRequest(flipping, "/privacy"));
    expect(second.headers.get("x-middleware-next")).toBe("1");
    expect(forwarded(second, NAME)).toBe(TB);
    expect(state.lookups).toEqual([flipping, flipping]);
  });
});
