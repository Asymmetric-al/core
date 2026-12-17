import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  getUser: vi.fn(),
  signOut: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Distinguish a local sign-out from a skipped session read when an expired staff cookie reaches the doorway. Neither the local scope option nor a skipped getUser is observable over HTTP.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: h.rpc,
    auth: { getUser: h.getUser, signOut: h.signOut },
  }),
}));

const { proxy: admin } = await import("../../../apps/admin/proxy");
const { proxy: missionary } = await import("../../../apps/missionary/proxy");

const SELECTOR = "abcdefghijklmnopqrstuvwxyz012345";
const SESSION = "sb-local-db-auth-token.0=fixture; asym-session=fixture";
const DOORWAY = "asym_doorway_csrf=csrf; asym_landing=landing";

const steps = [
  ["the invitation's landing", "redeem"],
  ["the invitation's acceptance", "accept"],
  ["the address change's landing", "redeem"],
  ["the address change's confirmation", "confirm"],
] as const;

const proxies = [
  ["Mission Control", admin, "http://localhost:3330"],
  ["the missionary workspace", missionary, "http://localhost:3002"],
] as const;

function press(origin: string, step: string, cookie: string | null) {
  return new NextRequest(`${origin}/auth/link/${SELECTOR}`, {
    method: "POST",
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/x-www-form-urlencoded",
      ...(cookie ? { cookie } : undefined),
    },
    body: new URLSearchParams({ step, csrf: "csrf" }).toString(),
  });
}

function expectDoorwayHeaders(response: Response) {
  expect(response.headers.get("cache-control")).toBe(
    "private, no-store, no-transform, max-age=0",
  );
  expect(response.headers.get("cdn-cache-control")).toBe("no-store");
  expect(response.headers.get("vercel-cdn-cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
}

function staffSession(
  state:
    | { state: "expired" }
    | { state: "active"; user_id: string; session_id: string },
) {
  h.rpc.mockImplementation(async (name: string) =>
    name === "check_staff_session"
      ? { data: state, error: null }
      : { data: null, error: { message: "not in this test" } },
  );
}

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "http://local-db.example",
    "fixture",
  );

  h.rpc.mockReset();
  h.getUser.mockReset().mockResolvedValue({
    data: { user: { id: "00000000-0000-4000-8000-0000000000c1" } },
    error: null,
  });
  h.signOut.mockReset().mockResolvedValue({ error: null });

  return restorePublicEnv;
});

describe.each(proxies)(
  "the protected-link doorway in %s",
  (_app, proxy, origin) => {
    describe.each(steps)("at %s", (_step, step) => {
      it("ends a staff session past its limits and hands the doorway no session", async () => {
        staffSession({ state: "expired" });

        const response = await proxy(
          press(origin, step, `${SESSION}; ${DOORWAY}`),
        );

        expect(h.rpc).toHaveBeenCalledWith("check_staff_session", {
          p_tenant_id: null,
          p_touch: false,
        });
        expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
        expect(response.headers.get("x-middleware-next")).toBe("1");
        const forwarded = response.headers.get("x-middleware-request-cookie");
        expect(forwarded).not.toContain("sb-local-db-auth-token");
        expect(forwarded).not.toContain("asym-session");
        expect(forwarded).toContain("asym_doorway_csrf=csrf");
        expect(forwarded).toContain("asym_landing=landing");
        expect(response.cookies.get("sb-local-db-auth-token.0")?.maxAge).toBe(
          0,
        );
        expect(response.cookies.get("asym-session")?.maxAge).toBe(0);
        expectDoorwayHeaders(response);
      });

      it("hands the doorway a session within its limits, as before", async () => {
        staffSession({
          state: "active",
          user_id: "00000000-0000-4000-8000-0000000000c1",
          session_id: "s1",
        });

        const response = await proxy(
          press(origin, step, `${SESSION}; ${DOORWAY}`),
        );

        expect(h.signOut).not.toHaveBeenCalled();
        expect(response.headers.get("x-middleware-next")).toBe("1");
        expect(response.headers.get("x-middleware-request-cookie")).toContain(
          "sb-local-db-auth-token.0=fixture",
        );
        expect(
          response.cookies.get("sb-local-db-auth-token.0"),
        ).toBeUndefined();
        expectDoorwayHeaders(response);
      });

      it("hands the doorway a request with no session, as before", async () => {
        const response = await proxy(press(origin, step, DOORWAY));
        expect(h.getUser).not.toHaveBeenCalled();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(response.headers.get("x-middleware-next")).toBe("1");
        expect(response.headers.get("x-middleware-request-cookie")).toBe(
          DOORWAY,
        );
        expectDoorwayHeaders(response);
      });
    });
  },
);
