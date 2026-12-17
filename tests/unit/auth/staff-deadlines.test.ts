import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  admitExemptRequest,
  routeToDashboard,
} from "../../../packages/auth/front";
import { createAuthMiddleware } from "../../../packages/auth/middleware";
import { carriesScopeOrFrontHeader } from "../../../packages/auth/operator-area";
import { readStaffSession } from "../../../packages/auth/staff-session";
import {
  readStaffDeadlines,
  staffDeadlinesOf,
} from "../../../packages/database/session-activity";

const session = vi.hoisted(() => ({ rpc: vi.fn(), signOut: vi.fn() }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The deadline reader and proxy use a placeholder cookie that the SDK would discard. Supply the same session and check_staff_session result for both clocks, including the unrestricted case.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: session.rpc,
    auth: {
      getUser: async () => ({ data: { user: { id: "user" } } }),
      signOut: session.signOut,
    },
  }),
}));

const idleEndsAt = "2026-12-05T11:00:00.123456+00:00";
const endsAt = "2026-12-05T20:00:00+00:00";
const checkedAt = "2026-12-05T10:00:00.000001+00:00";
const cookie = "sb-local-db-auth-token.0=fixture; asym-session=fixture";
const forwarded = "x-middleware-request-x-asym-staff-deadlines";

const gate = createAuthMiddleware({
  roleClass: "staff",
  tenantAddress: true,
  protectedRoutePrefixes: ["/"],
  webStudio: { readCookie: async () => ({ kind: "absent" }) },
});

function answer(data: typeof active | { state: "unrestricted" }) {
  session.rpc.mockImplementation(async (name: string) =>
    name === "check_staff_session"
      ? { data, error: null }
      : { data: null, error: { message: "not in this test" } },
  );
}

const active = {
  state: "active",
  user_id: "user",
  session_id: "session",
  proof: null,
  idle_ends_at: idleEndsAt,
  ends_at: endsAt,
  checked_at: checkedAt,
};

beforeEach(() => {
  stubSupabasePublicEnv("http://local-db.example", "fixture");
  session.rpc.mockReset();
  session.signOut.mockReset().mockResolvedValue({ error: null });
});

afterEach(() => vi.unstubAllEnvs());

describe("the staff session's deadlines", () => {
  it("are read from an active answer", async () => {
    answer(active);
    await expect(
      readStaffSession({ rpc: session.rpc }, null, false),
    ).resolves.toEqual({
      state: "active",
      userId: "user",
      sessionId: "session",
      proof: null,
      deadlines: { idleEndsAt, endsAt, checkedAt },
    });
  });

  it("are none without the database's own clock reading", () => {
    expect(staffDeadlinesOf({ idleEndsAt, endsAt })).toBeNull();
    expect(
      staffDeadlinesOf({ idleEndsAt, endsAt, checkedAt: "not a time" }),
    ).toBeNull();
  });

  it("reach a page of a limited session through Proxy", async () => {
    answer(active);

    const response = await gate(
      new NextRequest("http://admin.localhost/choose-organization", {
        headers: { host: "admin.localhost", cookie },
      }),
    );

    expect(response.status).toBe(200);
    expect(
      readStaffDeadlines(
        new Headers({
          "x-asym-staff-deadlines": response.headers.get(forwarded) ?? "",
        }),
      ),
    ).toEqual({ idleEndsAt, endsAt, checkedAt });
  });

  it.each([
    ["the app's API", "/api/admin/workers"],
    ["Eve", "/eve/v1/session"],
  ])("do not reach %s", async (_label, path) => {
    answer(active);

    const response = await gate(
      new NextRequest(`http://admin.localhost${path}`, {
        headers: { host: "admin.localhost", cookie },
      }),
    );

    expect(response.headers.get(forwarded)).toBeNull();
  });

  it("a page of a session with no idle limit gets none, and a copy the request brought is dropped", async () => {
    answer({ state: "unrestricted" });

    const response = await gate(
      new NextRequest("http://admin.localhost/choose-organization", {
        headers: {
          host: "admin.localhost",
          cookie,
          "x-asym-staff-deadlines": JSON.stringify({
            idleEndsAt,
            endsAt,
            checkedAt,
          }),
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get(forwarded)).toBeNull();
  });

  it("are not a scope claim, so the operator checks do not read them as one", () => {
    expect(
      carriesScopeOrFrontHeader(
        new Headers({
          "x-asym-staff-deadlines": JSON.stringify({
            idleEndsAt,
            endsAt,
            checkedAt,
          }),
        }),
      ),
    ).toBe(false);
  });

  it("a copy a session-less call to Web Studio's REST routes brought is dropped", async () => {
    const response = await gate(
      new NextRequest("http://admin.localhost/web-studio/api/pages", {
        headers: {
          host: "admin.localhost",
          "x-asym-staff-deadlines": JSON.stringify({
            idleEndsAt,
            endsAt,
            checkedAt,
          }),
        },
      }),
    );

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get(forwarded)).toBeNull();
  });

  it("a copy the front forwards to a dashboard is dropped", async () => {
    const key = "k".repeat(48);

    const response = await routeToDashboard(
      new NextRequest("http://localhost:25160/admin/donors", {
        headers: {
          host: "localhost:25160",
          "x-asym-staff-deadlines": JSON.stringify({
            idleEndsAt,
            endsAt,
            checkedAt,
          }),
        },
      }),
      {
        FRONT_ADMIN_ORIGIN: "http://localhost:25161",
        FRONT_MISSIONARY_ORIGIN: "http://localhost:25162",
        FRONT_STAMP_KEY_ADMIN: key,
        FRONT_STAMP_KEY_MISSIONARY: key,
      },
    );

    expect(response?.headers.get("x-middleware-rewrite")).toBe(
      "http://localhost:25161/admin/donors",
    );
    expect(response?.headers.get(forwarded)).toBeNull();
  });

  it("a copy an exempt request brought is dropped", async () => {
    const response = await admitExemptRequest(
      new NextRequest("http://admin.localhost/login", {
        headers: {
          host: "admin.localhost",
          "x-asym-staff-deadlines": JSON.stringify({
            idleEndsAt,
            endsAt,
            checkedAt,
          }),
        },
      }),
      "/login",
      "staff",
    );

    expect(response.headers.get(forwarded)).toBeNull();
  });
});
