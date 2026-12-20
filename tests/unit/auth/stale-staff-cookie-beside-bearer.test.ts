import { z } from "zod";
import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const h = vi.hoisted(() => ({
  cookieUser: "00000000-0000-4000-8000-0000000000c1",
  rpc: vi.fn(),
  signOut: vi.fn(),
  bearer: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: A stale cookie and a refused bearer require independent answers and a count of cookie sign-outs to verify which session survives.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: h.rpc,
    auth: {
      getUser: async () => ({ data: { user: { id: h.cookieUser } } }),
      signOut: h.signOut,
    },
  }),
}));

const { proxy: admin } = await import("../../../apps/admin/proxy");
const { proxy: missionary } = await import("../../../apps/missionary/proxy");

const cookie = "sb-local-db-auth-token.0=fixture; asym-session=fixture";

const claims = Buffer.from(JSON.stringify({ role: "authenticated" })).toString(
  "base64url",
);

const authorization = `Bearer fixture.${claims}.signature`;

const bearers = [
  [
    "another login's valid bearer",
    {
      state: "active",
      user_id: "00000000-0000-4000-8000-0000000000b2",
      session_id: "other-login",
      proof: null,
      deadlines: null,
    },
  ],
  [
    "the same person's valid bearer",
    {
      state: "active",
      user_id: h.cookieUser,
      session_id: "same-person",
      proof: null,
      deadlines: null,
    },
  ],
  ["a bearer of a login with no staff row", { state: "unrestricted" }],
] as const;

const routes = [
  [
    "a Web Studio API read",
    () =>
      admin(
        new NextRequest("http://localhost:3330/web-studio/api/pages", {
          headers: { authorization, cookie },
        }),
      ),
  ],
  [
    "the sign-out of other sessions",
    () =>
      missionary(
        new NextRequest("http://localhost:3002/api/auth/other-sessions", {
          method: "POST",
          headers: {
            origin: "http://localhost:3002",
            "sec-fetch-site": "same-origin",
            authorization,
            cookie,
          },
        }),
      ),
  ],
] as const;

const unexpected: string[] = [];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      if (
        request.method !== "POST" ||
        request.url !==
          "http://local-db.example/rest/v1/rpc/check_staff_session"
      ) {
        unexpected.push(request.url);
        throw new Error("Unexpected staff session request");
      }

      const accessToken = request.headers
        .get("authorization")
        ?.replace(/^Bearer /, "");

      const args = z
        .object({ p_tenant_id: z.string().nullable(), p_touch: z.boolean() })
        .parse(await request.json());

      return Response.json(
        await h.bearer(accessToken, args.p_tenant_id, args.p_touch),
      );
    },
  );

  const restorePublicEnv = stubSupabasePublicEnv(
    "http://local-db.example",
    "fixture",
  );

  h.rpc
    .mockReset()
    .mockImplementation(async (name: string) =>
      name === "check_staff_session"
        ? { data: { state: "expired" }, error: null }
        : { data: null, error: { message: "not in this test" } },
    );
  h.signOut.mockReset().mockResolvedValue({ error: null });
  h.bearer.mockReset();

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
});

const sameUser = bearers[1][1];

function signalActivity() {
  return missionary(
    new NextRequest("http://localhost:3002/api/auth/activity", {
      method: "POST",
      headers: {
        origin: "http://localhost:3002",
        "sec-fetch-site": "same-origin",
        "x-asym-activity": "1",
        authorization,
        cookie,
      },
    }),
  );
}

function cookieWithinLimits() {
  h.rpc.mockImplementation(async (name: string) =>
    name === "check_staff_session"
      ? {
          data: { state: "active", user_id: h.cookieUser, session_id: "c" },
          error: null,
        }
      : { data: null, error: { message: "not in this test" } },
  );
}

describe("a bearer beside a staff cookie at the activity address", () => {
  it("is not renewed when the cookie is past its limits", async () => {
    h.bearer.mockResolvedValue(sameUser);
    const response = await signalActivity();
    expect(response.status).toBe(401);
    expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(h.bearer).not.toHaveBeenCalledWith(expect.anything(), null, true);
  });

  it("is renewed when the cookie is within its limits", async () => {
    cookieWithinLimits();
    h.bearer.mockResolvedValue(sameUser);
    const response = await signalActivity();
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(h.bearer).toHaveBeenCalledWith(expect.anything(), null, true);
  });
});

describe.each(routes)(
  "a refused bearer beside a staff cookie on %s",
  (_route, send) => {
    it.each(["expired", "forbidden", "unavailable"] as const)(
      "ends the cookie's session when it is past its limits too: the bearer is %s",
      async (state) => {
        h.bearer.mockResolvedValue({ state });
        const response = await send();
        expect([401, 503]).toContain(response.status);
        expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
        expect(response.cookies.get("sb-local-db-auth-token.0")?.maxAge).toBe(
          0,
        );
        expect(response.cookies.get("asym-session")?.maxAge).toBe(0);
      },
    );

    it("is refused and the cookie's session kept when the cookie is within its limits", async () => {
      cookieWithinLimits();
      h.bearer.mockResolvedValue({ state: "expired" });
      const response = await send();
      expect(response.status).toBe(401);
      expect(h.signOut).not.toHaveBeenCalled();
      expect(response.cookies.get("sb-local-db-auth-token.0")).toBeUndefined();
    });
  },
);

describe.each(routes)(
  "a staff cookie past its limits on %s",
  (_route, send) => {
    it.each(bearers)(
      "is refused and its session ended beside %s",
      async (_kind, state) => {
        h.bearer.mockResolvedValue(state);
        const response = await send();
        expect(response.status).toBe(401);
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(h.rpc).toHaveBeenCalledWith("check_staff_session", {
          p_tenant_id: null,
          p_touch: false,
        });
        expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
        expect(response.cookies.get("sb-local-db-auth-token.0")?.maxAge).toBe(
          0,
        );
        expect(response.cookies.get("asym-session")?.maxAge).toBe(0);
      },
    );
  },
);
