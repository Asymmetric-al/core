import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ctx: vi.fn(),
  rpc: vi.fn(),
  write: vi.fn(),
  check: vi.fn(),
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: h.ctx,
  requestScopeOf: () => ({ tenantId: "tenant", assignmentId: "staff" }),
}));

vi.mock("../../../../packages/api/src/shared/request-session-client", () => ({
  createRequestSessionClient: async () => ({ rpc: h.rpc }),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: { rpc: h.write } }),
}));

vi.mock("../../../../packages/api/src/auth/password", () => ({
  checkCurrentPassword: h.check,
}));

const email = "staff@localhost.test";

const handlers = () =>
  import("../../../../packages/api/src/auth/staff-password-proof");

function req(path: string, body?: unknown, host = "localhost:3130") {
  return new NextRequest(
    "http://" + host + "/api/admin/staff-session/" + path,
    {
      method: body ? "POST" : "GET",
      headers: {
        host,
        origin: "http://" + host,
        "content-type": "application/json",
        "x-forwarded-for": "127.0.0.1",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  h.ctx.mockResolvedValue({
    isAuthenticated: true,
    userId: "subject",
    email,
    tenantId: "tenant",
    assignment: { membershipRole: "staff", tenantId: "tenant" },
  });
  h.rpc.mockResolvedValue({
    data: {
      state: "active",
      user_id: "subject",
      session_id: "session",
      proof: null,
    },
    error: null,
  });
  h.write.mockResolvedValue({ data: true, error: null });
  h.check.mockResolvedValue(null);
});

it("records password proof in the same session and organization after checking the current password", async () => {
  const password = randomUUID();

  const res = await (
    await handlers()
  ).passwordPOST(req("password", { password }));

  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(h.check).toHaveBeenCalledWith(
    expect.anything(),
    "subject",
    email,
    password,
  );
  expect(h.write).toHaveBeenCalledWith("record_staff_proof", {
    p_user_id: "subject",
    p_session_id: "session",
    p_tenant_id: "tenant",
    p_method: "password",
  });
});

it("rejects a tenant-owned credential endpoint before opening the session", async () => {
  expect(
    (
      await (
        await handlers()
      ).passwordPOST(
        req("password", { password: randomUUID() }, "ministry.example.org"),
      )
    ).status,
  ).toBe(404);
  expect(h.check).not.toHaveBeenCalled();
  expect(h.ctx).not.toHaveBeenCalled();
});
