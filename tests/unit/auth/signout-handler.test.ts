import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = global.fetch;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  process.env = {
    ...ORIGINAL_ENV,
    E2E_AUTH_BYPASS: "false",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  };
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
  global.fetch = ORIGINAL_FETCH;
});

describe("api/auth/signout (D-18, fix round 1, R6: the cookie module's one cache header)", () => {
  it("uses current-session Supabase signout scope explicitly", async () => {
    const { signOutCurrentSession } =
      await import("../../../packages/api/src/auth/signout");

    const signOut = vi.fn(async () => ({ error: null }));

    await expect(signOutCurrentSession({ auth: { signOut } })).resolves.toEqual(
      { error: null },
    );
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  }, 30_000);

  it("refuses requests without origin, referer, or same-origin sec-fetch-site (403, no-store)", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");
    const fetchSpy = vi.fn();
    global.fetch = fetchSpy;

    const refusedHeaders: Record<string, string>[] = [
      {},
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "none" },
    ];

    for (const headers of refusedHeaders) {
      const request = new Request("http://localhost/api/auth/signout", {
        method: "POST",
        headers,
      });

      const response = await POST(request);
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe(
        "private, no-cache, no-store, must-revalidate, max-age=0",
      );
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects Origin headers carrying a path or trailing slash while still accepting Referer URLs with a path", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");

    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : input.toString();

      if (url.endsWith("/auth/v1/logout?scope=local")) {
        return new Response(null, { status: 204 });
      }

      return Response.json({}, { status: 200 });
    });

    global.fetch = fetchSpy;

    for (const badOrigin of [
      "https://app.asymmetric.al/some/path",
      "https://app.asymmetric.al/",
      "http://localhost/path",
      "http://localhost/",
    ]) {
      const url = badOrigin.startsWith("https://")
        ? "https://app.asymmetric.al/api/auth/signout"
        : "http://localhost/api/auth/signout";

      const res = await POST(
        new Request(url, {
          method: "POST",
          headers: { origin: badOrigin },
        }),
      );

      expect(res.status, badOrigin).toBe(403);
      expect(res.headers.get("cache-control")).toBe(
        "private, no-cache, no-store, must-revalidate, max-age=0",
      );
    }

    expect(fetchSpy).not.toHaveBeenCalled();

    const refererRes = await POST(
      new Request("https://app.asymmetric.al/api/auth/signout", {
        method: "POST",
        headers: { referer: "https://app.asymmetric.al/some/path" },
      }),
    );

    expect(refererRes.status).toBe(200);
  });

  it("allows same-origin sec-fetch-site when origin and referer are absent", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : input.toString();

        if (url.includes("/auth/v1/logout")) {
          return new Response("", { status: 204 });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    );

    const request = new Request("http://localhost/api/auth/signout", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
  });

  it("rejects cross-origin requests", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");

    const request = new Request("http://localhost/api/auth/signout", {
      method: "POST",
      headers: { origin: "https://evil.example.com" },
    });

    const response = await POST(request);
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
  });

  it("accepts loopback same-port requests across localhost and 127.0.0.1", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : input.toString();

        if (url.includes("/auth/v1/logout")) {
          return new Response("", { status: 204 });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    );

    const request = new Request("http://localhost:3005/api/auth/signout", {
      method: "POST",
      headers: {
        origin: "http://127.0.0.1:3005",
        cookie: "sb-uljrxxfqekbbeajaztet-auth-token=demo-token",
      },
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
  });

  it("returns ok true on valid same-origin request", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : input.toString();

        if (url.includes("/auth/v1/logout")) {
          return new Response("", { status: 204 });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    );

    const request = new Request("http://localhost/api/auth/signout", {
      method: "POST",
      headers: {
        origin: "http://localhost",
        cookie: "sb-uljrxxfqekbbeajaztet-auth-token=demo-token",
      },
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
  });

  it("returns 503 when public Supabase config is missing", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");
    process.env.NEXT_PUBLIC_SUPABASE_URL = "";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "";
    process.env.E2E_AUTH_BYPASS = "false";

    const request = new Request("http://localhost/api/auth/signout", {
      method: "POST",
      headers: { origin: "http://localhost" },
    });

    const response = await POST(request);
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
  });

  it("clears the e2e bypass cookie when bypass mode is enabled", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");
    process.env.E2E_AUTH_BYPASS = "true";

    const request = new Request("http://localhost/api/auth/signout", {
      method: "POST",
      headers: {
        origin: "http://localhost",
        cookie: "asym_e2e_auth=test-cookie",
      },
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(response.headers.get("set-cookie")).toContain("asym_e2e_auth=");
  });

  // The E2E sign-in and Demo Access set the app's own bypass cookie
  // (`E2E_AUTH_COOKIE_NAMES`), which the proxy honours before the legacy
  // one: a sign-out that cleared only the legacy cookie left the person
  // signed in under the bypass (AL-2675, Web Studio's "Log out").
  it("clears the app's own e2e bypass cookie as well as the legacy one", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");
    process.env.E2E_AUTH_BYPASS = "true";

    const request = new Request("http://localhost:3030/api/auth/signout", {
      method: "POST",
      headers: {
        origin: "http://localhost:3030",
        cookie: "asym_e2e_auth_admin=test-cookie",
      },
    });

    const response = await POST(request);
    expect(response.status).toBe(200);

    const cleared = response.headers
      .getSetCookie()
      .filter((cookie) => /max-age=0/i.test(cookie))
      .map((cookie) => cookie.slice(0, cookie.indexOf("=")));

    expect(cleared).toEqual(
      expect.arrayContaining(["asym_e2e_auth", "asym_e2e_auth_admin"]),
    );
    // Only this app's: the donor portal and the missionary workspace share
    // the host's cookies and keep their own sessions.
    expect(cleared).not.toContain("asym_e2e_auth_donor");
    expect(cleared).not.toContain("asym_e2e_auth_missionary");
  });
});
