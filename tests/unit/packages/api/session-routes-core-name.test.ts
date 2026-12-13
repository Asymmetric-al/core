import { afterEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({
  createClient: vi.fn(async () => {
    throw new Error("the provider was reached");
  }),
  createServerClient: vi.fn(() => {
    throw new Error("the provider was reached");
  }),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: provider.createClient,
}));

vi.mock("@supabase/ssr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@supabase/ssr")>()),
  createServerClient: provider.createServerClient,
}));

const ORGANIZATION_NAME = "giving.ministry-example.org";
const NAME_TENANT = "00000000-0000-0000-0000-000000000001";

type Handler = (request: Request) => Promise<Response> | Response;

const ROUTES: ReadonlyArray<readonly [string, string, () => Promise<Handler>]> =
  [
    [
      "/api/auth/session",
      "GET",
      async () =>
        (await import("../../../../packages/api/src/auth/session"))
          .GET as Handler,
    ],
    [
      "/api/auth/sign-in",
      "POST",
      async () =>
        (await import("../../../../packages/api/src/auth/sign-in"))
          .POST as Handler,
    ],
    [
      "/api/auth/password",
      "POST",
      async () =>
        (await import("../../../../packages/api/src/auth/password"))
          .POST as Handler,
    ],
    [
      "/api/auth/signout",
      "POST",
      async () =>
        (await import("../../../../packages/api/src/auth/signout"))
          .POST as Handler,
    ],
    [
      "/api/auth/other-sessions",
      "POST",
      async () =>
        (await import("../../../../packages/api/src/auth/other-sessions"))
          .POST as Handler,
    ],
    [
      "/api/auth/demo-account",
      "GET",
      async () =>
        (await import("../../../../packages/api/src/auth/demo-account"))
          .GET as Handler,
    ],
    [
      "/api/auth/demo-account",
      "POST",
      async () =>
        (await import("../../../../packages/api/src/auth/demo-account"))
          .POST as Handler,
    ],
    [
      "/api/auth/activity",
      "GET",
      async () =>
        (await import("../../../../packages/api/src/auth/activity"))
          .GET as Handler,
    ],
    [
      "/api/auth/activity",
      "POST",
      async () =>
        (await import("../../../../packages/api/src/auth/activity"))
          .POST as Handler,
    ],
  ];

function requestOn(host: string, path: string, method: string, headers = {}) {
  return new Request(`https://${host}${path}`, {
    method,
    headers: {
      host,
      origin: `https://${host}`,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      cookie: "sb-local-db-auth-token=fixture",
      ...headers,
    },
    ...(method === "POST"
      ? { body: JSON.stringify({ email: "a@example.test", password: "x" }) }
      : {}),
  });
}

afterEach(() => {
  provider.createClient.mockClear();
  provider.createServerClient.mockClear();
  vi.unstubAllEnvs();
});

describe("n5 part 2 carry, item 6: each session route refuses a name that is not Core's on its own", () => {
  it.each(ROUTES)(
    "%s (%s) answers 404 no-store on an organization's name before any provider call",
    async (path, method, load) => {
      const handler = await load();

      const response = await handler(
        requestOn(ORGANIZATION_NAME, path, method),
      );

      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(provider.createClient).not.toHaveBeenCalled();
      expect(provider.createServerClient).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES)(
    "%s (%s) answers 404 no-store on a Core host that the proxy marked as an organization's name",
    async (path, method, load) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      const handler = await load();

      const response = await handler(
        requestOn("admin.asymmetric.al", path, method, {
          "x-asym-name-tenant": NAME_TENANT,
        }),
      );

      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(provider.createClient).not.toHaveBeenCalled();
      expect(provider.createServerClient).not.toHaveBeenCalled();
    },
  );
});
