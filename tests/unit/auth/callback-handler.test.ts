import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../../packages/api/src/auth/callback";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const fixture = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  writes: new Array<{
    name: string;
    value: string;
    options?: { maxAge?: number };
  }>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The callback's real code exchange needs a writable request cookie store to distinguish issued session cookies from rejected exchanges.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () =>
      Array.from(fixture.cookies, ([name, value]) => ({ name, value })),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      fixture.writes.push({ name, value, options });
      fixture.cookies.set(name, value);
    },
  }),
}));

const USER = {
  id: "8bc2cdfd-1607-4a44-8ab8-4a972ce9b7af",
  aud: "authenticated",
  role: "authenticated",
  email: "fixture@example.com",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-10-07T00:00:00Z",
};

/**
 * AL-2675: the callback lands a person on the home of a live membership
 * class, read through `current_user_assignments`; it never reads
 * `profiles.role`, so a profiles request fails the test.
 */
function fakeAuthFetch(
  options: { rejectExchange?: boolean; classes?: string[] } = {},
) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : input.toString();

    if (url.includes("/auth/v1/token")) {
      return Response.json(
        options.rejectExchange
          ? { error_code: "bad_code_verifier", message: "Invalid auth code" }
          : {
              access_token: "fixture-access-token",
              token_type: "bearer",
              expires_in: 3600,
              refresh_token: "fixture-refresh-token",
              user: USER,
            },
        { status: options.rejectExchange ? 400 : 200 },
      );
    }

    if (url.endsWith("/auth/v1/user")) {
      return Response.json(USER);
    }

    if (url.includes("/rest/v1/rpc/current_user_assignments")) {
      return Response.json(
        (options.classes ?? ["donor"]).map((role, index) => ({
          id: `00000000-0000-4000-8000-00000000000${index}`,
          user_id: USER.id,
          tenant_id: "00000000-0000-0000-0000-000000000001",
          role,
          staff_role: role === "staff" ? "development" : null,
          is_tenant_admin: false,
          updated_at: "2026-11-17T00:00:00Z",
        })),
      );
    }

    if (url.includes("/rest/v1/account_links?")) {
      return Response.json([
        { party_id: "00000000-0000-4000-8000-000000000101" },
      ]);
    }

    if (url.endsWith("/rest/v1/rpc/donor_own_record")) {
      return Response.json([{ id: "00000000-0000-4000-8000-000000000102" }]);
    }

    throw new Error(`Unexpected fake auth request: ${url}`);
  });
}

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://callback-fixture.supabase.co",
    "fixture-anon-key",
  );

  fixture.cookies.clear();
  fixture.writes.length = 0;
  fixture.cookies.set(
    "sb-callback-fixture-auth-token-code-verifier",
    JSON.stringify("fixture-code-verifier"),
  );

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Supabase auth callback redirects", () => {
  it("keeps a successful session exchange private while writing its cookies", async () => {
    vi.stubGlobal("fetch", fakeAuthFetch());

    const response = await GET(
      new Request("https://give.asymmetric.al/auth/callback?code=fixture-code"),
    );

    expect(response.status).toBe(307);
    // Relative, so the browser stays on the host it used (see below).
    expect(response.headers.get("location")).toBe("/donor-dashboard");
    expect(
      fixture.writes.some(
        ({ name, value }) =>
          name === "sb-callback-fixture-auth-token" &&
          value.includes("base64-"),
      ),
    ).toBe(true);
    expect(
      fixture.writes.some(
        ({ name, value, options }) =>
          name === "sb-callback-fixture-auth-token-code-verifier" &&
          value === "" &&
          options?.maxAge === 0,
      ),
    ).toBe(true);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("expires")).toBe("0");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });

  it.each([
    ["%2Fprofile", "/profile"],
    ["https%3A%2F%2Fother.example%2F", "/no-access"],
  ])(
    "keeps the fallback destination safe and private for next=%s",
    async (next, destination) => {
      vi.stubGlobal("fetch", fakeAuthFetch({ classes: [] }));

      const response = await GET(
        new Request(
          `https://give.asymmetric.al/auth/callback?code=fixture-code&next=${next}`,
        ),
      );

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(destination);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("expires")).toBe("0");
      expect(response.headers.get("pragma")).toBe("no-cache");
    },
  );

  it("lands on the app's own class when the person holds it, else the first by precedence (AL-2675)", async () => {
    vi.stubGlobal("fetch", fakeAuthFetch({ classes: ["staff", "donor"] }));

    const own = await GET(
      new Request(
        "https://give.asymmetric.al/auth/callback?code=fixture-code",
        {
          headers: { "x-asym-role-class": "donor" },
        },
      ),
    );

    expect(own.headers.get("location")).toBe("/donor-dashboard");

    fixture.cookies.set(
      "sb-callback-fixture-auth-token-code-verifier",
      JSON.stringify("fixture-code-verifier"),
    );

    const fallback = await GET(
      new Request("https://give.asymmetric.al/auth/callback?code=fixture-code"),
    );

    expect(fallback.headers.get("location")).toBe("/");
  });

  it("keeps a rejected exchange private without issuing session cookies", async () => {
    vi.stubGlobal("fetch", fakeAuthFetch({ rejectExchange: true }));

    const response = await GET(
      new Request("https://give.asymmetric.al/auth/callback?code=invalid-code"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "/login?error=Could%20not%20authenticate",
    );
    expect(fixture.writes).toEqual([]);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("expires")).toBe("0");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });

  it("keeps the browser on the host it used when the server names another", async () => {
    // The Next dev server reports a request to 127.0.0.1 as localhost in
    // request.url. Session cookies belong to the browser's host, so an
    // absolute redirect built from request.url signed the person out.
    vi.stubGlobal("fetch", fakeAuthFetch());

    const response = await GET(
      new Request("http://localhost:3105/auth/callback?code=fixture-code", {
        headers: { host: "127.0.0.1:3105" },
      }),
    );

    const location = response.headers.get("location") ?? "";
    expect(location).toBe("/donor-dashboard");
    expect(location).not.toMatch(/^[a-z]+:/i);
  });

  it.each([
    ["Mission Control", "staff"],
    ["the missionary workspace", "missionary"],
  ])(
    "lands a person of %s on its home, relative to the browser's host, where the proxy enters their tenant address (AL-2675)",
    async (_app, roleClass) => {
      // The tenant address must not undo WP1.4: the callback stays relative,
      // and its home (`/`) is where the proxy sends the person on to their
      // prefix or the chooser (tests/unit/auth/tenant-address-public-paths.test.ts).
      vi.stubGlobal("fetch", fakeAuthFetch({ classes: [roleClass] }));

      const response = await GET(
        new Request("http://localhost:3330/auth/callback?code=fixture-code", {
          headers: { host: "127.0.0.1:3330", "x-asym-role-class": roleClass },
        }),
      );

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("/");
    },
  );

  it("returns a private failure redirect without exchanging a missing code", async () => {
    const fetch = fakeAuthFetch();
    vi.stubGlobal("fetch", fetch);

    const response = await GET(
      new Request("https://give.asymmetric.al/auth/callback"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/login?error=");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("expires")).toBe("0");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(fetch).not.toHaveBeenCalled();
    expect(fixture.writes).toEqual([]);
  });
});
