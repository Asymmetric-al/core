import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import {
  donorRequest,
  expectRefused,
  forwarded,
  HOME_A,
  NAME,
  resetOnMode,
  SITE_A,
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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Count session reads on exact exemptions and their near misses, including calls an SDK could answer from an empty cookie jar without contacting Auth.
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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Check the exempt route before any verified-host client is constructed. A fetch observer cannot detect allocation followed by an early return.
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

const CORE = "localhost:25160";

const donorModule = await import("../../../../apps/donor/proxy");

beforeEach(() => {
  stubSupabasePublicEnv();
  resetOnMode(state);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("on: exact exempt paths and playwright-ready source pin", () => {
  const EXEMPT = [
    "/api/health",
    "/api/health/migrations",
    "/api/playwright-ready",
  ];

  it("makes no lookup, replaces a client's x-asym-name-tenant with Core's stamp (AL-2671 N5 part 2 invariant 3), and strips x-asym-front-* and x-forwarded-host on each exempt path and with a trailing slash on Core's name", async () => {
    for (const base of EXEMPT) {
      for (const path of [base, `${base}/`]) {
        state.lookups = [];
        state.lookupClients = 0;

        const res = await donorModule.proxy(
          donorRequest(CORE, path, {
            headers: {
              [NAME]: TB,
              "x-forwarded-host": "evil.example.test",
              "x-asym-front-origin": "https://evil.example.test",
              "x-asym-front-stamp": "v1.1.forged",
              "x-asym-front-extra": "forged",
            },
          }),
        );

        expect(res.headers.get("x-middleware-next"), path).toBe("1");
        expect(forwarded(res, NAME), path).toBe("core");
        expect(forwarded(res, "x-forwarded-host"), path).toBeNull();
        expect(forwarded(res, "x-asym-front-origin"), path).toBeNull();
        expect(forwarded(res, "x-asym-front-stamp"), path).toBeNull();
        expect(forwarded(res, "x-asym-front-extra"), path).toBeNull();
        expect(state.lookups, path).toEqual([]);
        expect(state.lookupClients, path).toBe(0);
      }
    }
  });

  it("never treats prefixes of exempt paths as exempt: an organization's name refuses them before any lookup", async () => {
    for (const path of [
      "/api/health/x",
      "/api/health/migrations/x",
      "/api/playwright-ready/x",
    ]) {
      for (const host of [SITE_A, HOME_A]) {
        state.lookups = [];
        state.sessionReads = 0;
        await expectRefused(
          await donorModule.proxy(donorRequest(host, path)),
          `${host} ${path}`,
        );
        expect(state.lookups, path).toEqual([]);
        expect(state.sessionReads, path).toBe(0);
      }
    }
  });

  it("pins apps/donor/app/api/playwright-ready/route.ts to GET returning only { status: 'ok' } and reading nothing", () => {
    const source = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../apps/donor/app/api/playwright-ready/route.ts",
          import.meta.url,
        ),
      ),
      "utf-8",
    ).trim();

    expect(source).toBe(
      'export function GET() {\n  return Response.json({ status: "ok" });\n}',
    );
  });
});
