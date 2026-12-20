// @vitest-environment jsdom
import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { NextRequest } from "next/server";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  assert,
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");

interface SessionFixture {
  user: { id: string } | null;
  signOut: ReturnType<
    typeof vi.fn<
      (options: {
        scope: string | null;
      }) => Promise<{ error: { status: number } | null }>
    >
  >;
}

const h = vi.hoisted((): SessionFixture => ({
  user: null,
  signOut: vi.fn(),
}));

const session = Buffer.from(
  JSON.stringify({
    access_token: "unit-session",
    refresh_token: "unit-refresh",
    expires_at: 4_102_444_800,
  }),
).toString("base64url");

aroundEach(async (runTest) => {
  const request = new NextRequest("https://localhost/", {
    headers: {
      host: "localhost",
      "x-forwarded-proto": "https",
      cookie: `__Host-sb-example-auth-token=base64-${session}`,
    },
  });

  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: "/page",
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: {
        default: { stale: 300, revalidate: 900, expire: 3600 },
      },
      staticPageGenerationTimeout: 60,
      cacheComponents: true,
      validationLevel: "warning",
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 50,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: () => {},
      onAfterTaskError: undefined,
    },
  });

  await workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, runTest),
  );
});

const unexpected: string[] = [];

async function send(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const endpoint = `${request.method} ${request.url}`;

  if (
    request.headers.get("apikey") === "anon-key" &&
    request.headers.get("authorization") === "Bearer unit-session"
  ) {
    if (endpoint === "GET https://example.supabase.co/auth/v1/user") {
      return h.user
        ? Response.json(h.user)
        : Response.json({ message: "Signed out" }, { status: 403 });
    }

    if (
      endpoint ===
      "POST https://example.supabase.co/auth/v1/logout?scope=others"
    ) {
      const { error } = await h.signOut({
        scope: new URL(request.url).searchParams.get("scope"),
      });

      return error
        ? Response.json({ message: "Unavailable" }, { status: error.status })
        : new Response(null, { status: 204 });
    }
  }

  unexpected.push(endpoint);
  throw new Error(`Unexpected provider request: ${endpoint}`);
}

beforeEach(() => {
  vi.stubGlobal("fetch", send);
  stubSupabasePublicEnv();
  h.signOut.mockReset().mockResolvedValue({ error: null });
  h.user = { id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d" };
});

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
  cleanup();
  vi.unstubAllEnvs();
});

describe("AL-2671 N6 PR 1, invariant 3: other sessions end on the server", () => {
  it("the route ends every other session of the request's own session and keeps this one", async () => {
    const { POST } =
      await import("../../../packages/api/src/auth/other-sessions");

    const response = await POST(
      new Request("http://localhost/api/auth/other-sessions", {
        method: "POST",
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(h.signOut).toHaveBeenCalledWith({ scope: "others" });
  });

  it("the route refuses a request with no session, and answers an outage without claiming success", async () => {
    const { POST } =
      await import("../../../packages/api/src/auth/other-sessions");

    h.user = null;
    expect(
      (
        await POST(
          new Request("http://localhost/api/auth/other-sessions", {
            method: "POST",
          }),
        )
      ).status,
    ).toBe(401);
    expect(h.signOut).not.toHaveBeenCalled();
    h.user = { id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d" };
    h.signOut.mockResolvedValue({ error: { status: 503 } });
    expect(
      (
        await POST(
          new Request("http://localhost/api/auth/other-sessions", {
            method: "POST",
          }),
        )
      ).status,
    ).toBe(503);
  });

  it("the button asks the route, and makes no provider client", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true }));

    vi.stubGlobal("fetch", request);

    const { SignOutOtherSessions } =
      await import("../../../packages/ui/components/auth/sign-out-other-sessions");

    render(<SignOutOtherSessions />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    await screen.findByText("You’re signed out everywhere else.");
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "/api/auth/other-sessions",
      {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: new Headers(),
      },
    );
  });

  it.each(["donor", "missionary"])(
    "the %s app serves the route as the shared one-line re-export",
    (app) => {
      const file = path.join(
        ROOT,
        `apps/${app}/app/api/auth/other-sessions/route.ts`,
      );

      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf-8")).toBe(
        'export { POST } from "@asym/api/auth/other-sessions";\n',
      );
    },
  );
});
