import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { DEMO_PROFILE_ID } from "../../../packages/auth/constants";
import {
  E2E_AUTH_COOKIE_NAMES,
  parseE2EAuthCookieValue,
} from "../../../packages/auth/e2e-auth";

const T = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = global.fetch;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  process.env = {
    ...ORIGINAL_ENV,
    NODE_ENV: "development",
    ALLOW_DEMO_ACCOUNTS: "true",
    E2E_AUTH_BYPASS: "false",
    E2E_AUTH_SECRET: "demo-account-test-secret",
    E2E_AUTH_ALLOWED_SUPABASE_REFS: "example",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "",
    DEMO_PASSWORD: "demo-password",
    DEMO_ADMIN_EMAIL: "demo-admin@example.com",
    DEMO_MISSIONARY_EMAIL: "demo-missionary@example.com",
    DEMO_DONOR_EMAIL: "demo-donor@example.com",
    E2E_AUTH_TENANT_ID: T,
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
  global.fetch = ORIGINAL_FETCH;
});

describe("api/auth/demo-account", () => {
  it("returns role availability on GET", async () => {
    const { GET } = await import("../../../packages/api/src/auth/demo-account");

    const response = await GET(
      new Request("http://localhost/api/auth/demo-account"),
    );

    expect(response.status).toBe(200);

    await expect(response.json()).resolves.toMatchObject({
      enabled: true,
      roles: { admin: true },
    });
  }, 20_000);

  it("offers and performs no demo sign-in on an organization's own donor address", async () => {
    process.env.DONOR_ACCOUNT_ZONE = "account.localhost:3000";

    const { GET, POST } =
      await import("../../../packages/api/src/auth/demo-account");

    const fetched = vi.spyOn(globalThis, "fetch");
    const url = "http://hope.account.localhost:3000/api/auth/demo-account";

    const headers = {
      host: "hope.account.localhost:3000",
      "x-asym-account-tenant": T,
      "content-type": "application/json",
    };

    for (const response of [
      await GET(new Request(url, { headers })),
      await POST(
        new Request(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ role: "donor" }),
        }),
      ),
    ]) {
      expect(response.status).toBe(404);
      expect(response.headers.get("set-cookie")).toBeNull();
    }

    expect(fetched).not.toHaveBeenCalled();
  });

  it("returns ok true and sets auth cookie on successful POST", async () => {
    const { POST } =
      await import("../../../packages/api/src/auth/demo-account");

    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : input.toString();

        if (url.includes("/auth/v1/token")) {
          return Response.json(
            {
              access_token: "access-token",
              token_type: "bearer",
              expires_in: 3600,
              refresh_token: "refresh-token",
              user: {
                id: "8bc2cdfd-1607-4a44-8ab8-4a972ce9b7af",
                aud: "authenticated",
                role: "authenticated",
                email: "demo-admin@example.com",
                app_metadata: { provider: "email", providers: ["email"] },
                user_metadata: {},
                identities: [],
                created_at: "2026-02-26T00:00:00Z",
              },
            },
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    );

    const request = new Request("http://localhost/api/auth/demo-account", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(response.headers.get("set-cookie")).toContain("sb-");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("expires")).toBe("0");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });

  it("sets the harness's E2E_AUTH_TENANT_ID and the seeded profile in the E2E bypass cookie (AL-2676: the organization comes from the harness, not a code constant)", async () => {
    vi.resetModules();
    process.env.E2E_AUTH_BYPASS = "true";

    const { POST } =
      await import("../../../packages/api/src/auth/demo-account");

    const request = new Request("http://localhost:3000/api/auth/demo-account", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "donor" }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      role: "donor",
      bypass: true,
    });

    const setCookie = response.headers.get("set-cookie") ?? "";

    const match = new RegExp(`${E2E_AUTH_COOKIE_NAMES.donor}=([^;]+)`).exec(
      setCookie,
    );

    expect(match?.[1]).toBeTruthy();

    const session = await parseE2EAuthCookieValue(
      decodeURIComponent(match?.[1] ?? ""),
    );

    expect(session).toMatchObject({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: T,
      profileId: DEMO_PROFILE_ID,
    });
  });

  it("fails closed for roles without a portal user mapping instead of minting an admin cookie", async () => {
    vi.resetModules();
    process.env.E2E_AUTH_BYPASS = "true";

    const { POST } =
      await import("../../../packages/api/src/auth/demo-account");

    const request = new Request("http://localhost:3000/api/auth/demo-account", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "delivery" }),
    });

    const response = await POST(request);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: "DEMO_ROLE_UNSUPPORTED_FOR_BYPASS",
    });
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("mints a bypass cookie with zero secret config for the example placeholder", async () => {
    // The whole point of "easy for anyone to test": no E2E_AUTH_SECRET /
    // E2E_AUTH_ALLOWED_SUPABASE_REFS needed against the placeholder datasource.
    vi.resetModules();
    process.env.E2E_AUTH_BYPASS = "true";
    delete process.env.E2E_AUTH_SECRET;
    delete process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";

    const { GET, POST } =
      await import("../../../packages/api/src/auth/demo-account");

    const availability = await GET(
      new Request("http://localhost/api/auth/demo-account"),
    );

    await expect(availability.json()).resolves.toMatchObject({
      availableRoles: { donor: true },
    });

    const request = new Request("http://localhost:3000/api/auth/demo-account", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "donor" }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie") ?? "").toContain(
      "asym_e2e_auth_donor=",
    );
  });

  it("reports E2E bypass unavailable on GET when a real datasource has no secret", async () => {
    vi.resetModules();
    process.env.E2E_AUTH_BYPASS = "true";
    delete process.env.E2E_AUTH_SECRET;
    // Real remote datasource → the public fallback does NOT apply.
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://realproj12345.supabase.co";

    const { GET } = await import("../../../packages/api/src/auth/demo-account");

    const response = await GET(
      new Request("http://localhost/api/auth/demo-account"),
    );

    expect(response.status).toBe(200);

    const payload = z
      .object({
        availableRoles: z.record(z.string(), z.boolean()),
        reason: z.string(),
      })
      .parse(await response.json());

    expect(payload.availableRoles.admin).toBe(false);
    expect(payload.availableRoles.donor).toBe(false);
    expect(payload.reason).toMatch(/E2E_AUTH_SECRET/);
  });

  it("returns 503 on POST when a real datasource has no secret", async () => {
    vi.resetModules();
    process.env.E2E_AUTH_BYPASS = "true";
    delete process.env.E2E_AUTH_SECRET;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://realproj12345.supabase.co";

    const { POST } =
      await import("../../../packages/api/src/auth/demo-account");

    const request = new Request("http://localhost:3000/api/auth/demo-account", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "donor" }),
    });

    const response = await POST(request);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: "DEMO_E2E_BYPASS_MISCONFIGURED",
    });
  });

  it("blocks demo login in production unless explicitly enabled", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    process.env.ALLOW_DEMO_ACCOUNTS = "false";

    const { POST } =
      await import("../../../packages/api/src/auth/demo-account");

    const request = new Request("http://localhost/api/auth/demo-account", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });

    const response = await POST(request);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: "DEMO_DISABLED",
    });
  });
});

const MISCONFIGURED_TENANTS: [string, string | undefined][] = [
  ["unset", undefined],
  ["empty", ""],
  ["a leading space", ` ${T}`],
  ["upper-case hex", T.toUpperCase()],
  ["a trailing no-break space", `${T} `],
  ["not a UUID", "not-a-uuid"],
];

function setTenantSetting(value: string | undefined) {
  if (value === undefined) {
    delete process.env.E2E_AUTH_TENANT_ID;
  } else {
    process.env.E2E_AUTH_TENANT_ID = value;
  }
}

function bypassPost(role: string) {
  return new Request("http://localhost:3000/api/auth/demo-account", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role }),
  });
}

describe("api/auth/demo-account E2E bypass without a canonical E2E_AUTH_TENANT_ID (AL-2676)", () => {
  it.each(MISCONFIGURED_TENANTS)(
    "refuses to mint with E2E_AUTH_TENANT_ID %s: POST 503 DEMO_E2E_BYPASS_MISCONFIGURED with no cookie, GET all roles false naming the setting",
    async (_label, value) => {
      vi.resetModules();
      process.env.E2E_AUTH_BYPASS = "true";
      setTenantSetting(value);

      const { GET, POST } =
        await import("../../../packages/api/src/auth/demo-account");

      for (const role of ["donor", "delivery"]) {
        const response = await POST(bypassPost(role));
        expect(response.status).toBe(503);
        await expect(response.json()).resolves.toMatchObject({
          ok: false,
          code: "DEMO_E2E_BYPASS_MISCONFIGURED",
        });
        expect(response.headers.get("set-cookie")).toBeNull();
      }

      const availability = await GET(
        new Request("http://localhost/api/auth/demo-account"),
      );

      const payload = z
        .object({
          availableRoles: z.record(z.string(), z.boolean()),
          reason: z.string(),
        })
        .parse(await availability.json());

      expect(payload.availableRoles).toEqual({
        admin: false,
        missionary: false,
        donor: false,
      });
      expect(payload.reason).toMatch(/E2E_AUTH_TENANT_ID/);
    },
  );

  it.each([
    ["unset", undefined],
    ["set", T],
  ])(
    "guard: with the setting %s, a missing signing key on a real datasource is the refusal named, read before the tenant setting",
    async (_label, value) => {
      vi.resetModules();
      process.env.E2E_AUTH_BYPASS = "true";
      delete process.env.E2E_AUTH_SECRET;
      process.env.NEXT_PUBLIC_SUPABASE_URL =
        "https://realproj12345.supabase.co";
      setTenantSetting(value);

      const { GET, POST } =
        await import("../../../packages/api/src/auth/demo-account");

      const response = await POST(bypassPost("donor"));
      expect(response.status).toBe(503);

      const body = z
        .object({ code: z.string(), detail: z.string() })
        .parse(await response.json());

      expect(body.code).toBe("DEMO_E2E_BYPASS_MISCONFIGURED");
      expect(body.detail).toMatch(/E2E_AUTH_SECRET/);
      expect(body.detail).not.toMatch(/E2E_AUTH_TENANT_ID/);

      const availability = await GET(
        new Request("http://localhost/api/auth/demo-account"),
      );

      const { reason } = z
        .object({ reason: z.string() })
        .parse(await availability.json());

      expect(reason).toMatch(/E2E_AUTH_SECRET/);
      expect(reason).not.toMatch(/E2E_AUTH_TENANT_ID/);
    },
  );

  it.each([
    ["unset", undefined],
    ["set", T],
  ])(
    "guard: with the setting %s, a datasource that is not allowlisted is the refusal named, read before the tenant setting",
    async (_label, value) => {
      vi.resetModules();
      process.env.E2E_AUTH_BYPASS = "true";
      process.env.NEXT_PUBLIC_SUPABASE_URL =
        "https://realproj12345.supabase.co";
      setTenantSetting(value);

      const { GET, POST } =
        await import("../../../packages/api/src/auth/demo-account");

      const response = await POST(bypassPost("donor"));
      expect(response.status).toBe(503);

      const body = z
        .object({ code: z.string(), detail: z.string() })
        .parse(await response.json());

      expect(body.code).toBe("DEMO_E2E_BYPASS_MISCONFIGURED");
      expect(body.detail).toMatch(/E2E_AUTH_ALLOWED_SUPABASE_REFS/);
      expect(body.detail).not.toMatch(/E2E_AUTH_TENANT_ID/);

      const availability = await GET(
        new Request("http://localhost/api/auth/demo-account"),
      );

      const { reason } = z
        .object({ reason: z.string() })
        .parse(await availability.json());

      expect(reason).toMatch(/E2E_AUTH_ALLOWED_SUPABASE_REFS/);
      expect(reason).not.toMatch(/E2E_AUTH_TENANT_ID/);
    },
  );
});
