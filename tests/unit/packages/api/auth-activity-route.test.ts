import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rpc: vi.fn(), bearer: vi.fn() }));
vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({ rpc: h.rpc }),
}));
vi.mock("../../../../packages/auth/staff-bearer-session", () => ({
  readBearerStaffSession: h.bearer,
}));

import { GET, POST } from "../../../../packages/api/src/auth/activity";

const idleEndsAt = "2026-12-05T11:00:00+00:00";
const endsAt = "2026-12-05T20:00:00+00:00";
const checkedAt = "2026-12-05T10:00:00+00:00";

function request(method: "GET" | "POST", headers: Record<string, string> = {}) {
  return new Request("https://admin.asymmetric.al/api/auth/activity", {
    method,
    headers: { host: "admin.asymmetric.al", ...headers },
  });
}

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
