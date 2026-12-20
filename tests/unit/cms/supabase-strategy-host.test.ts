import { AuthSessionMissingError, createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWebStudioCallerResolver } from "../../../apps/admin/src/cms/auth/supabase-strategy";

const names: string[] = [];

const createSupabaseClient = vi.fn(
  (
    _url: string,
    _key: string,
    options: { cookieOptions: { name: string } },
  ) => {
    names.push(options.cookieOptions.name);

    const client = createClient<Database>(_url, _key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { fetch: async () => Response.json(null) },
    });

    vi.spyOn(client.auth, "getUser").mockResolvedValue({
      data: { user: null },
      error: new AuthSessionMissingError(),
    });
    vi.spyOn(client.auth, "getSession").mockResolvedValue({
      data: { session: null },
      error: null,
    });

    return client;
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
        createSupabaseClient,
        readWebStudioCookie: async () => ({ kind: "absent" }),
      });

      await resolve({
        headers: new Headers({ cookie: `${name}=base64-e30` }),
        request: { method: "GET", url },
      });
      expect(names).toEqual([name]);
    },
  );
});
