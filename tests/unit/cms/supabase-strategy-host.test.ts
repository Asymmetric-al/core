import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWebStudioCallerResolver } from "../../../apps/admin/src/cms/auth/supabase-strategy";

const names: string[] = [];

const createSupabaseClient = vi.fn(
  (_url: string, _key: string, options: unknown) => {
    names.push(
      (options as { cookieOptions: { name: string } }).cookieOptions.name,
    );

    return {
      auth: {
        getUser: async () => ({ data: { user: null }, error: null }),
        getSession: async () => ({ data: { session: null }, error: null }),
      },
      rpc: vi.fn(async () => ({ data: null, error: null })),
      from: vi.fn(),
    };
  },
);

beforeEach(() => {
  names.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2671 N6 PR 1 addendum 1, A8(b): Web Studio's two server-client sites agree on a request with no Host", () => {
  it.each([
    ["http://localhost:3000/web-studio/api/pages", "sb-example-auth-token"],
    [
      "https://studio.ministry.org/web-studio/api/pages",
      "__Host-sb-example-auth-token",
    ],
  ])(
    "the caller resolver names the cookie from the request's own address %s, as openCoreSession does",
    async (url, name) => {
      const resolve = createWebStudioCallerResolver({
        createSupabaseClient: createSupabaseClient as never,
        readWebStudioCookie: async () => null,
      });

      await resolve({
        headers: new Headers({ cookie: `${name}=base64-e30` }),
        request: { method: "GET", url },
      } as never);
      expect(names).toEqual([name]);
    },
  );
});
