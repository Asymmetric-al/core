import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ getUserCalls: 0, rpcCalls: 0 }));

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
        state.getUserCalls += 1;
        return { data: { user: null } };
      },
    },
    rpc: async () => {
      state.rpcCalls += 1;
      return { data: [], error: null };
    },
  }),
}));
vi.mock("../../../scripts/load-workspace-env.mjs", () => ({
  loadWorkspaceEnvironment: () => ({}),
}));

import {
  DONOR_ACCOUNT_ROOTS,
  DONOR_HOME_REDIRECT_ROOTS,
} from "../../../apps/donor/lib/route-policy";
import { scrubInviteFragmentFromUrl } from "../../../packages/lib/monitoring/sentry-policy";

const APPS = {
  admin: {
    proxy: () => import("../../../apps/admin/proxy"),
    config: () => import("../../../apps/admin/next.config"),
    link: () => import("../../../apps/admin/app/auth/link/[selector]/route"),
    recovery: () => import("../../../apps/admin/app/api/auth/recovery/route"),
    emailChange: () =>
      import("../../../apps/admin/app/api/auth/email-change/route"),
  },
  missionary: {
    proxy: () => import("../../../apps/missionary/proxy"),
    config: () => import("../../../apps/missionary/next.config"),
    link: () =>
      import("../../../apps/missionary/app/auth/link/[selector]/route"),
    recovery: () =>
      import("../../../apps/missionary/app/api/auth/recovery/route"),
    emailChange: () =>
      import("../../../apps/missionary/app/api/auth/email-change/route"),
  },
  donor: {
    proxy: () => import("../../../apps/donor/proxy"),
    config: () => import("../../../apps/donor/next.config"),
    link: () => import("../../../apps/donor/app/auth/link/[selector]/route"),
    recovery: () => import("../../../apps/donor/app/api/auth/recovery/route"),
    emailChange: () =>
      import("../../../apps/donor/app/api/auth/email-change/route"),
  },
} as const;

const SELECTOR = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const VERIFIER = "ZYXWVUTSRQPONMLKJIHGFEDCBA9876543210zyxwvut";
const PROTECTED = {
  "cache-control": "private, no-store, no-transform, max-age=0",
  "cdn-cache-control": "no-store",
  "vercel-cdn-cache-control": "no-store",
  "referrer-policy": "no-referrer",
};

beforeEach(() => {
  state.getUserCalls = 0;
  state.rpcCalls = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("AL-2671 N4 2a: the doorway's path is wired on all three apps", () => {
  it.each(["admin", "missionary", "donor"] as const)(
    "the %s proxy passes /auth/link/<selector> to its route with the protected-action headers, signing no one in and reading nothing",
    async (app) => {
      const { proxy } = await APPS[app].proxy();
      for (const method of ["GET", "HEAD", "POST"]) {
        const response = await proxy(
          new NextRequest(
            new URL(`/auth/link/${SELECTOR}`, "http://localhost:3030"),
            { method },
          ),
        );
        expect(response.headers.get("location"), method).toBeNull();
        expect(response.status, method).toBe(200);
        for (const [name, value] of Object.entries(PROTECTED))
          expect(response.headers.get(name), `${method} ${name}`).toBe(value);
      }
      expect(state.getUserCalls).toBe(0);
      expect(state.rpcCalls).toBe(0);
    },
  );

  it("is a donor account root, never one the home name redirects", () => {
    expect(DONOR_ACCOUNT_ROOTS).toContain("/auth/link");
    expect(DONOR_HOME_REDIRECT_ROOTS).not.toContain("/auth/link");
  });

  it("scrubs the verifier from a doorway address in monitoring, under any base path", () => {
    for (const base of ["", "/admin", "/missionary"])
      expect(
        scrubInviteFragmentFromUrl(
          `https://a.example.test${base}/auth/link/${SELECTOR}#v1.${VERIFIER}`,
        ),
      ).toBe(`https://a.example.test${base}/auth/link/${SELECTOR}`);
  });

  it.each(["admin", "missionary", "donor"] as const)(
    "the %s build answers the doorway's path with the protected-action headers last, over any site-wide header",
    async (app) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
      const exported = (await APPS[app].config()).default;
      const config =
        typeof exported === "function"
          ? await exported("phase-production-build", { defaultConfig: {} })
          : exported;
      const rules = (await config.headers?.()) ?? [];
      const doorwayRule = rules.findIndex(
        (rule) => rule.source === "/auth/link/:path*",
      );
      expect(doorwayRule).toBeGreaterThanOrEqual(0);
      const headers = Object.fromEntries(
        rules[doorwayRule]!.headers.map((h) => [h.key.toLowerCase(), h.value]),
      );
      expect(headers).toMatchObject(PROTECTED);
      for (const later of rules.slice(doorwayRule + 1))
        expect(
          later.headers.some((h) => h.key.toLowerCase() === "referrer-policy"),
        ).toBe(false);
    },
  );

  it.each(["admin", "missionary", "donor"] as const)(
    "the %s app mounts the doorway and the recovery request from Core's shared handlers",
    async (app) => {
      const route = await APPS[app].link();
      const ask = await APPS[app].recovery();
      const shared = await import("../../../packages/api/src/auth/doorway");
      const asking =
        await import("../../../packages/api/src/auth/recovery-request");
      expect(route.GET).toBe(shared.GET);
      expect(route.HEAD).toBe(shared.HEAD);
      expect(route.POST).toBe(shared.POST);
      expect(ask.POST).toBe(asking.POST);
    },
  );

  it.each(["admin", "missionary", "donor"] as const)(
    "the %s app mounts the change of e-mail request from Core's shared handler (N4 2c, ruling D3)",
    async (app) => {
      const route = await APPS[app].emailChange();
      const shared =
        await import("../../../packages/api/src/auth/email-change-request");
      expect(route.POST).toBe(shared.POST);
    },
  );

  it("only the donor app mounts the registration request, from Core's shared handler (N4 2b, ruling D4)", async () => {
    const { existsSync } = await import("node:fs");
    const mounted = (app: string) =>
      existsSync(
        new URL(
          `../../../apps/${app}/app/api/auth/registration/route.ts`,
          import.meta.url,
        ),
      );
    expect(mounted("admin")).toBe(false);
    expect(mounted("missionary")).toBe(false);
    const route =
      await import("../../../apps/donor/app/api/auth/registration/route");
    const shared =
      await import("../../../packages/api/src/auth/registration-request");
    expect(route.POST).toBe(shared.POST);
  });
});
