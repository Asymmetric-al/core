// @vitest-environment jsdom
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { NextRequest } from "next/server";
import { cleanup, render } from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { PayloadClipboardGuard } from "../../../apps/admin/src/cms-ui/web-studio/shell/payload-clipboard";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

declare const jsdom: {
  cookieJar: { setCookieSync: (cookie: string, url: string) => void };
};

function inRequest<T>(request: NextRequest, read: () => Promise<T>) {
  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: request.nextUrl.pathname,
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 60 } },
      cacheComponents: true,
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: vi.fn<(callback: () => void) => void>(),
      onAfterTaskError: undefined,
    },
  });

  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, read),
  );
}

const unexpected: string[] = [];

async function provider(input: RequestInfo | URL, init?: RequestInit) {
  const req = new Request(input, init);

  const session = {
    access_token: "fixture-access",
    refresh_token: "fixture-refresh",
    expires_in: 3600,
    token_type: "bearer",
    user: { id: "second-person" },
  };

  const url = new URL(req.url);

  if (
    url.origin === "https://example.supabase.co" &&
    req.headers.get("apikey") === "fixture"
  ) {
    if (
      req.method === "POST" &&
      url.pathname === "/auth/v1/token" &&
      (url.search === "?grant_type=pkce" ||
        url.search === "?grant_type=password")
    ) {
      return Response.json(session);
    }

    if (
      req.method === "GET" &&
      url.pathname === "/auth/v1/user" &&
      req.headers.get("authorization") === "Bearer fixture-access"
    ) {
      return Response.json(session.user);
    }

    if (
      req.method === "POST" &&
      url.pathname === "/rest/v1/rpc/current_user_assignments" &&
      req.headers.get("authorization") === "Bearer fixture-access"
    ) {
      return Response.json([]);
    }
  }

  unexpected.push(`${req.method} ${req.url}`);
  throw new Error("Unexpected clipboard provider request");
}

const mounts = {
  missionary: {
    callback: () => import("../../../apps/missionary/app/auth/callback/route"),
    recovery: () =>
      import("../../../apps/missionary/app/forgot-password/callback/route"),
    demo: () =>
      import("../../../apps/missionary/app/api/auth/demo-account/route"),
    signout: () =>
      import("../../../apps/missionary/app/api/auth/signout/route"),
  },
  donor: {
    callback: () => import("../../../apps/donor/app/auth/callback/route"),
    recovery: () =>
      import("../../../apps/donor/app/(auth)/forgot-password/callback/route"),
    demo: () => import("../../../apps/donor/app/api/auth/demo-account/route"),
    signout: () => import("../../../apps/donor/app/api/auth/signout/route"),
  },
};

beforeEach(() => {
  vi.stubEnv("ALLOW_DEMO_ACCOUNTS", "true");
  vi.stubEnv("DEMO_MISSIONARY_EMAIL", "fixture@example.test");
  vi.stubEnv("DEMO_DONOR_EMAIL", "fixture@example.test");
  vi.stubEnv("DEMO_PASSWORD", "fixture");

  const restorePublicEnv = stubSupabasePublicEnv(
    "https://example.supabase.co",
    "fixture",
  );

  vi.stubGlobal("fetch", provider);
  localStorage.setItem("_payloadClipboard", "first person's copied block");
  jsdom.cookieJar.setCookieSync(
    "asym_clipboard_reset=; Path=/; Max-Age=0",
    document.URL,
  );
  vi.stubEnv("E2E_AUTH_BYPASS", "false");

  return restorePublicEnv;
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

describe.each(["missionary", "donor"] as const)(
  "%s session on the same browser",
  (app) => {
    describe.each(["1", "0"])("switch %s", (mode) => {
      it.each(["callback", "recovery", "demo", "signout"] as const)(
        "clears the previous person's copy on the next admin page after %s only on the shared origin",
        async (way) => {
          vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode);
          vi.stubEnv(
            "CORE_APP_BASE_PATH",
            mode === "1" && app === "missionary" ? "/missionary" : "",
          );
          const origin = "https://tenant.asymmetric.al";

          const posting = way === "demo" || way === "signout";

          const callback = new NextRequest(
            `${origin}/auth/callback?code=fixture`,
            {
              headers: {
                host: "tenant.asymmetric.al",
                cookie: `__Host-sb-example-auth-token-code-verifier=base64-${Buffer.from(JSON.stringify("fixture-verifier")).toString("base64url")}`,
              },
            },
          );

          const response = posting
            ? await (
                await mounts[app][way]()
              ).POST(
                new Request(`${origin}/api/auth/${way}`, {
                  method: "POST",
                  headers: { origin, "content-type": "application/json" },
                  body: JSON.stringify({ role: app }),
                }),
              )
            : await inRequest(
                callback,
                async () => await (await mounts[app][way]()).GET(callback),
              );

          expect(response.status).toBe(posting ? 200 : 307);

          const mark = response.headers
            .getSetCookie()
            .find((value) => value.startsWith("asym_clipboard_reset="));

          const reset: unknown = expect.stringMatching(
            /^asym_clipboard_reset=1; Path=\/; SameSite=lax$/i,
          );

          expect(mark).toEqual(mode === "1" ? reset : undefined);

          if (mode === "1") {
            assert.isDefined(mark);
            jsdom.cookieJar.setCookieSync(mark, document.URL);
          }

          render(<PayloadClipboardGuard />);
          expect(localStorage.getItem("_payloadClipboard")).toBe(
            mode === "1" ? null : "first person's copied block",
          );
        },
      );
    });
  },
);
