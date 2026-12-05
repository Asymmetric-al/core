import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  cookieUser: "00000000-0000-4000-8000-0000000000c1",
  rpc: vi.fn(),
  signOut: vi.fn(),
  bearer: vi.fn(),
}));
vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "http://local-db.example",
    key: "fixture",
    keyType: "anon",
  }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: h.rpc,
    auth: {
      getUser: async () => ({ data: { user: { id: h.cookieUser } } }),
      signOut: h.signOut,
    },
  }),
}));
vi.mock("../../../packages/auth/staff-bearer-session", () => ({
  readBearerStaffSession: h.bearer,
}));

const { proxy: admin } = await import("../../../apps/admin/proxy");
const { proxy: missionary } = await import("../../../apps/missionary/proxy");

const cookie = "sb-local-db-auth-token.0=fixture; asym-session=fixture";
const claims = Buffer.from(JSON.stringify({ role: "authenticated" })).toString(
  "base64url",
);
const authorization = "Bearer fixture." + claims + ".signature";

const bearers = [
  [
    "another login's valid bearer",
    {
      state: "active",
      userId: "00000000-0000-4000-8000-0000000000b2",
      sessionId: "other-login",
      proof: null,
      deadlines: null,
    },
  ],
  [
    "the same person's valid bearer",
    {
      state: "active",
      userId: h.cookieUser,
      sessionId: "same-person",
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

beforeEach(() => {
  h.rpc
    .mockReset()
    .mockImplementation(async (name: string) =>
      name === "check_staff_session"
        ? { data: { state: "expired" }, error: null }
        : { data: null, error: { message: "not in this test" } },
    );
  h.signOut.mockReset().mockResolvedValue({ error: null });
  h.bearer.mockReset();
});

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
