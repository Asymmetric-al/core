import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../../../../packages/api/src/auth/activity";

const h = vi.hoisted(() => ({ rpc: vi.fn(), bearer: vi.fn() }));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({ rpc: h.rpc }),
}));

vi.mock("../../../../packages/auth/staff-bearer-session", () => ({
  readBearerStaffSession: h.bearer,
}));

const idleEndsAt = "2026-12-05T11:00:00+00:00";
const endsAt = "2026-12-05T20:00:00+00:00";
const checkedAt = "2026-12-05T10:00:00+00:00";

const SESSION_COOKIE = "__Host-sb-127-auth-token=base64-e30";

function request(method: "GET" | "POST", headers?: Record<string, string>) {
  return new Request("https://admin.asymmetric.al/api/auth/activity", {
    method,
    headers: {
      host: "admin.asymmetric.al",
      ...(headers ?? { cookie: SESSION_COOKIE }),
    },
  });
}

const notExecutable = {
  data: null,
  error: {
    code: "42501",
    message: "permission denied for function check_staff_session",
  },
};

beforeEach(() => {
  h.rpc.mockReset().mockResolvedValue({
    data: {
      state: "active",
      user_id: "user",
      session_id: "session",
      proof: null,
      idle_ends_at: idleEndsAt,
      ends_at: endsAt,
      checked_at: checkedAt,
    },
    error: null,
  });
  h.bearer.mockReset();
});

describe.each([
  ["GET", GET],
  ["POST", POST],
] as const)("%s /api/auth/activity", (_method, handler) => {
  it("answers the session's deadlines without renewing them itself", async () => {
    const response = await handler(request(_method));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toEqual({
      idleEndsAt,
      endsAt,
      checkedAt,
    });
    expect(h.rpc).toHaveBeenCalledWith("check_staff_session", {
      p_tenant_id: null,
      p_touch: false,
    });
  });

  it("answers no deadline for a session with no idle limit", async () => {
    h.rpc.mockResolvedValue({ data: { state: "unrestricted" }, error: null });
    const response = await handler(request(_method));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      idleEndsAt: null,
      endsAt: null,
    });
  });

  it.each([
    ["expired", 401],
    ["forbidden", 401],
  ] as const)("refuses a session that is %s", async (state, status) => {
    h.rpc.mockResolvedValue({ data: { state }, error: null });
    const response = await handler(request(_method));
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("answers 503 when the session cannot be read", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    const response = await handler(request(_method));
    expect(response.status).toBe(503);
  });

  it.each([
    ["no cookie and no bearer", {}],
    ["an unrelated authorization scheme", { authorization: "Basic sample" }],
    ["a bare scheme without a token", { authorization: "Bearer" }],
    ["only cookies that are not a session's", { cookie: "theme=dark" }],
  ])(
    "answers a request with %s as signed out, without asking the provider",
    async (_label, headers) => {
      h.rpc.mockResolvedValue(notExecutable);
      const response = await handler(request(_method, headers));
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toContain("no-store");
      await expect(response.json()).resolves.toEqual({
        code: "SESSION_EXPIRED",
        error: "Sign in again.",
      });
      expect(h.rpc).not.toHaveBeenCalled();
      expect(h.bearer).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["the session cookie", SESSION_COOKIE],
    ["a chunk of the session cookie", "__Host-sb-127-auth-token.0=%E0%A4"],
    ["the session cookie under its earlier name", "sb-127-auth-token=x"],
    ["the session cookie beside others", `theme=dark; ${SESSION_COOKIE}`],
  ])("keeps 503 when the provider cannot check %s", async (_label, cookie) => {
    h.rpc.mockResolvedValue(notExecutable);
    const response = await handler(request(_method, { cookie }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      code: "SESSION_UNAVAILABLE",
    });
    expect(h.rpc).toHaveBeenCalledOnce();
  });

  it("checks the session cookie beside an unrelated authorization scheme", async () => {
    const response = await handler(
      request(_method, {
        cookie: SESSION_COOKIE,
        authorization: "Basic sample",
      }),
    );

    expect(response.status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("check_staff_session", {
      p_tenant_id: null,
      p_touch: false,
    });
    expect(h.bearer).not.toHaveBeenCalled();
  });

  it("keeps 503 when the provider cannot check a bearer", async () => {
    h.bearer.mockResolvedValue({ state: "unavailable" });

    const response = await handler(
      request(_method, { authorization: "Bearer token" }),
    );

    expect(response.status).toBe(503);
    expect(h.bearer).toHaveBeenCalledWith("token", null, false);
  });

  it("still refuses a bearer the provider rejects, as before", async () => {
    h.bearer.mockResolvedValue({ state: "expired" });

    const response = await handler(
      request(_method, { authorization: "Bearer token" }),
    );

    expect(response.status).toBe(401);
    expect(h.bearer).toHaveBeenCalledWith("token", null, false);
  });

  it("reads a bearer caller's own session, never renewing it", async () => {
    h.bearer.mockResolvedValue({
      state: "active",
      userId: "user",
      sessionId: "session",
      proof: null,
      deadlines: { idleEndsAt, endsAt, checkedAt },
    });

    const response = await handler(
      request(_method, { authorization: "Bearer token" }),
    );

    await expect(response.json()).resolves.toEqual({
      idleEndsAt,
      endsAt,
      checkedAt,
    });
    expect(h.bearer).toHaveBeenCalledWith("token", null, false);
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
