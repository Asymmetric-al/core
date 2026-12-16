import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { GET } from "../../../packages/api/src/auth/session";

const OTHER_ORGANIZATION = "00000000-0000-0000-0000-00000000000a";

const PROVIDER_USER = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  aud: "authenticated",
  role: "authenticated",
  email: "ada@example.test",
  phone: "+15550100",
  email_confirmed_at: "2026-11-01T00:00:00Z",
  last_sign_in_at: "2026-12-01T00:00:00Z",
  app_metadata: { provider: "email", tenant_id: OTHER_ORGANIZATION },
  user_metadata: { full_name: "Ada Lovelace", tenant_id: OTHER_ORGANIZATION },
  identities: [{ id: "i-1", provider: "email", identity_data: {} }],
  factors: [{ id: "f-1", factor_type: "totp", status: "verified" }],
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-02T00:00:00Z",
  is_anonymous: false,
  a_field_added_later: "anything",
};

const NAMED = ["email", "id"];

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Provide the real session client's host and cookie outside Next to check both user projections against a provider record containing extra identity fields.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () => [
      {
        name: "sb-session-fixture-auth-token",
        value: `base64-${Buffer.from(
          JSON.stringify({
            access_token: "fixture-access-token",
            refresh_token: "fixture-refresh",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: PROVIDER_USER,
          }),
        ).toString("base64url")}`,
      },
    ],
  }),
}));

const unexpected: string[] = [];

beforeEach(() => {
  const restore = stubSupabasePublicEnv(
    "https://session-fixture.supabase.co",
    "fixture-anon-key",
  );

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (
        request.method === "GET" &&
        url.origin === "https://session-fixture.supabase.co" &&
        request.headers.get("authorization") === "Bearer fixture-access-token"
      ) {
        if (url.pathname === "/auth/v1/user") {
          return Response.json(PROVIDER_USER);
        }

        if (
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${PROVIDER_USER.id}`
        ) {
          return Response.json([]);
        }
      }

      unexpected.push(request.url);
      throw new Error("Unexpected session read");
    },
  );

  return restore;
});

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("AL-2671 N6 PR 1 addendum 1, A3: the session route names the user's fields too", () => {
  it.each(["/api/auth/session", "/api/auth/session?profile=1"])(
    "%s answers exactly the named user fields: no metadata, no identities, no provider internals, nothing added later",
    async (path) => {
      const response = await GET(new Request(`http://localhost:3000${path}`));
      const text = await response.text();

      const body = z
        .object({ user: z.record(z.string(), z.string()) })
        .parse(JSON.parse(text));

      expect(Object.keys(body.user).sort()).toEqual(NAMED);
      expect(body.user).toEqual({
        id: PROVIDER_USER.id,
        email: PROVIDER_USER.email,
      });
      expect(text).not.toContain(OTHER_ORGANIZATION);
      expect(text).not.toContain("identities");
    },
  );
});
