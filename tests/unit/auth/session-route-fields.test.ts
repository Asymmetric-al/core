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

const USER = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "ada@example.test",
};

const NAMED = [
  "avatar_url",
  "display_name",
  "email",
  "first_name",
  "id",
  "last_name",
  "user_id",
];

const STORED = NAMED.filter((field) => field !== "email");

const ROW = {
  id: "p-1",
  user_id: USER.id,
  email: "ada.before@example.test",
  first_name: "Ada",
  last_name: "Lovelace",
  display_name: "Ada",
  avatar_url: null,
  full_name: "Ada Lovelace",
  phone: "+1 555 0100",
  tenant_id: "00000000-0000-0000-0000-00000000000b",
  role: "admin",
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-02T00:00:00Z",
  a_column_added_later: "anything",
};

const h = vi.hoisted(() => ({ select: vi.fn() }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The profile projection runs through the real server client. Supply its project cookie and host outside Next so the offline provider receives the session token on the profiles read.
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
            user: USER,
          }),
        ).toString("base64url")}`,
      },
    ],
  }),
}));

const unexpected: string[] = [];

beforeEach(() => {
  h.select.mockReset();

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
          return Response.json(USER);
        }

        if (
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${USER.id}`
        ) {
          h.select(url.searchParams.get("select"));

          return Response.json([ROW]);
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

describe("AL-2671 N6 PR 1 fix round 1, R4: the session route names the profile fields it returns", () => {
  it("asks for the named fields one by one, never every column", async () => {
    await GET(new Request("http://localhost:3000/api/auth/session?profile=1"));
    expect(h.select).toHaveBeenCalledOnce();

    const firstCall = h.select.mock.calls[0];
    assert.isDefined(firstCall);

    const columns = String(firstCall[0])
      .split(",")
      .map((column) => column.trim())
      .sort();

    expect(columns).toEqual(STORED);
  });

  it("answers exactly the named fields: no organization, no role, nothing added later", async () => {
    const response = await GET(
      new Request("http://localhost:3000/api/auth/session?profile=1"),
    );

    const body = z
      .object({ profile: z.record(z.string(), z.string().nullable()) })
      .parse(await response.json());

    expect(Object.keys(body.profile).sort()).toEqual(NAMED);
    expect(body.profile.email).toBe(USER.email);
    expect(body.profile).not.toHaveProperty("tenant_id");
    expect(body.profile).not.toHaveProperty("role");
  });
});
