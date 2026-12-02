import { randomUUID, randomInt } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ctx: vi.fn(),
  rpc: vi.fn(),
  write: vi.fn(),
  check: vi.fn(),
  take: vi.fn(),
  release: vi.fn(),
  lease: vi.fn(),
  list: vi.fn(),
  enroll: vi.fn(),
  verify: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@asym/auth/context", () => ({
  getAuthContext: h.ctx,
  requestScopeOf: () => ({ tenantId: "tenant", assignmentId: "staff" }),
}));
vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    rpc: h.rpc,
    auth: {
      mfa: {
        listFactors: h.list,
        enroll: h.enroll,
        challengeAndVerify: h.verify,
        unenroll: h.remove,
      },
      refreshSession: async () => ({ error: null }),
    },
  }),
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: { rpc: h.write } }),
}));
vi.mock("../../../../packages/api/src/auth/password", () => ({
  checkCurrentPassword: h.check,
}));
vi.mock("../../../../packages/api/src/identity/protected-links", () => ({
  takeLinkIssuanceLease: h.lease,
  releaseLinkIssuanceLease: vi.fn(),
}));
vi.mock("../../../../packages/api/src/identity/sign-in-limits", () => ({
  takeSignInAttempt: h.take,
  releaseSignInAttempt: h.release,
}));
const state = {
  state: "active",
  user_id: "subject",
  session_id: "session",
  proof: null as "password" | "totp" | null,
};
const email = "staff@localhost.test";
const id = randomUUID();
const code = () => String(randomInt(100000, 1000000));
const handlers = () =>
  import("../../../../packages/api/src/auth/staff-credentials");
function req(path: string, body?: unknown, host = "admin.localhost") {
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
function factors(verified: boolean) {
  h.list.mockResolvedValue({
    data: {
      all: [
        {
          id,
          factor_type: "totp",
          status: verified ? "verified" : "unverified",
        },
      ],
    },
    error: null,
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  state.proof = null;
  h.ctx.mockResolvedValue({
    isAuthenticated: true,
    userId: "subject",
    email,
    tenantId: "tenant",
    assignment: { membershipRole: "staff", tenantId: "tenant" },
  });
  h.rpc.mockImplementation(async (name) => ({
    data: name === "check_staff_session" ? state : false,
    error: null,
  }));
  h.list.mockResolvedValue({ data: { all: [] }, error: null });
  h.write.mockResolvedValue({ data: true, error: null });
  h.check.mockResolvedValue(null);
  h.lease.mockResolvedValue("held");
  h.take.mockResolvedValue({});
  h.verify.mockResolvedValue({ error: null });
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
it("a known verified factor and visitor reservation precede a single challenge and proof write", async () => {
  factors(true);
  const res = await (
    await handlers()
  ).verifyPOST(req("verify", { factorId: id, code: code() }));
  expect(res.status).toBe(200);
  expect(h.verify).toHaveBeenCalledTimes(1);
  expect(h.take).toHaveBeenCalledWith(
    expect.objectContaining({ address: expect.stringContaining("127.0.0.1") }),
  );
  expect(h.write).toHaveBeenCalledWith(
    "record_staff_proof",
    expect.objectContaining({ p_method: "totp" }),
  );
});
it("an exhausted visitor reservation changes nothing", async () => {
  factors(true);
  h.take.mockResolvedValue(null);
  expect(
    (
      await (
        await handlers()
      ).verifyPOST(req("verify", { factorId: id, code: code() }))
    ).status,
  ).toBe(429);
  expect(h.verify).not.toHaveBeenCalled();
  expect(h.write).not.toHaveBeenCalled();
});
it.each(["enrol", "remove"] as const)(
  "requires proof before %s",
  async (action) => {
    factors(true);
    const res = await (
      await handlers()
    )[action === "enrol" ? "enrolPOST" : "removePOST"](
      req(action, { factorId: id }),
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(h.enroll).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  },
);
it("allows first enrolment after password proof and returns its setup key only in the uncached answer", async () => {
  state.proof = "password";
  const secret = randomUUID();
  h.enroll.mockResolvedValue({
    data: { id, totp: { qr_code: "", secret } },
    error: null,
  });
  const res = await (await handlers()).enrolPOST(req("enrol", {}));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect((await res.json()).secret === secret).toBe(true);
  expect(h.write).not.toHaveBeenCalled();
});
it("never replaces a verified authenticator on password proof alone", async () => {
  state.proof = "password";
  factors(true);
  expect(
    (await (await handlers()).removePOST(req("remove", { factorId: id })))
      .status,
  ).toBe(403);
  expect(h.remove).not.toHaveBeenCalled();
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
