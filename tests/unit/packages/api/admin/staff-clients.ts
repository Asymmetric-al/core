import type { Database, RpcFunctionName } from "@asym/database/types";
import type { CookieMethodsServer } from "@supabase/ssr";
import type {
  PostgrestSingleResponse,
  SupabaseClientOptions,
} from "@supabase/supabase-js";
import { afterAll, afterEach, assert, beforeEach, vi } from "vitest";

type Functions = Database["public"]["Functions"];

export interface SessionRpc {
  rpc: <Name extends RpcFunctionName>(
    name: Name,
    args?: Functions[Name]["Args"],
    options?: {
      count?: "exact" | "planned" | "estimated";
      get?: boolean;
      head?: boolean;
    },
  ) => PromiseLike<PostgrestSingleResponse<Functions[Name]["Returns"]>>;
}

const { serviceClient, scopedClient } = vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "staff-service-fixture");

  return {
    serviceClient: vi.fn(() => {
      throw new Error("Unexpected service client");
    }),
    scopedClient:
      vi.fn<
        (headers: Headers, options: SupabaseClientOptions<"public">) => void
      >(),
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: A forbidden service client can be constructed and discarded without making a request. Reject its key at the SDK constructor and forward caller clients.
vi.mock("@supabase/supabase-js", async (original) => {
  const sdk = await original<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (...args: Parameters<typeof sdk.createClient<Database>>) =>
      args[1] === "staff-service-fixture"
        ? serviceClient()
        : sdk.createClient<Database>(...args),
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: A refused route can open a scoped session without querying it. Observe construction and forward the original options to the real SDK.
vi.mock("@supabase/ssr", async (original) => {
  const sdk = await original<typeof import("@supabase/ssr")>();

  return {
    ...sdk,
    createServerClient: (
      url: string,
      key: string,
      options: SupabaseClientOptions<"public"> & {
        cookies: CookieMethodsServer;
      },
    ) => {
      const headers = new Headers(options.global?.headers);

      if (
        headers.has("x-asym-tenant") ||
        headers.has("x-asym-assignment") ||
        headers.has("authorization")
      ) {
        scopedClient(headers, options);
      }

      return sdk.createServerClient<Database>(url, key, options);
    },
  };
});

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "staff-service-fixture");
});

afterEach(() => {
  assert.deepEqual(serviceClient.mock.calls, []);
});

afterAll(() => vi.unstubAllEnvs());

export { serviceClient, scopedClient };
