import { serverEnv } from "@asym/env";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  enrolPOST,
  removePOST,
} from "../../../../packages/api/src/operator/mfa";

const OPERATOR = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "owner@example.test",
};

function factor(id: string, status: "verified" | "unverified") {
  return {
    id,
    friendly_name: "Authenticator",
    factor_type: "totp",
    status,
    created_at: `2026-11-26T10:00:0${id.length % 10}Z`,
  };
}

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-operator");
});

const h = vi.hoisted(() => ({
  level: "aal1",
  factors: [] as { id: string; status: string; factor_type: string }[],
  staleReads: [] as { id: string; status: string }[][],
  lease: null as string | null,
  leases: 0,
  enroll: vi.fn(),
  unenroll: vi.fn(),
  refreshSession: vi.fn(),
  take: vi.fn(),
  release: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: OPERATOR }, error: null }),
      refreshSession: h.refreshSession,
      mfa: {
        listFactors: async () => {
          await Promise.resolve();
          const stale = h.staleReads.shift();

          return { data: { all: stale ?? [...h.factors] }, error: null };
        },
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: h.level },
          error: null,
        }),
        enroll: h.enroll,
        challengeAndVerify: vi.fn(),
        unenroll: h.unenroll,
      },
    },
    rpc: async (fn: string) =>
      fn === "caller_is_platform_operator"
        ? { data: true, error: null }
        : { data: null, error: { code: "42883" } },
  }),
}));

const database = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);

  if (new URL(request.url).origin !== serverEnv.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error("Unexpected database destination");
  }

  const { pathname, searchParams } = new URL(request.url);

  if (request.headers.get("authorization") !== "Bearer offline-operator") {
    throw new Error("Missing the operator ledger client");
  }

  if (request.method !== "POST" || searchParams.size !== 0) {
    throw new Error("Expected a lease command");
  }

  if (pathname === "/rest/v1/rpc/take_link_issuance_lease") {
    const { p_account } = z
      .strictObject({ p_account: z.string() })
      .parse(await request.json());

    return Response.json(await h.take(p_account));
  }

  if (pathname === "/rest/v1/rpc/release_link_issuance_lease") {
    const { p_account, p_token } = z
      .strictObject({ p_account: z.string(), p_token: z.string() })
      .parse(await request.json());

    await h.release(p_account, p_token);

    return new Response(null, { status: 204 });
  }

  throw new Error(`Unexpected lease request ${pathname}`);
});

function post(path: string, body: unknown) {
  return new Request(`https://ops.example.test${path}`, {
    method: "POST",
    headers: {
      host: "ops.example.test",
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.7",
    },
    body: JSON.stringify(body),
  });
}

const remove = (factorId: string) =>
  removePOST(post("/api/operator/mfa/remove", { factorId }));

const enrol = () => enrolPOST(post("/api/operator/mfa/enrol", {}));

const verifiedLeft = () =>
  h.factors.filter((one) => one.status === "verified").map((one) => one.id);

beforeEach(() => {
  vi.stubGlobal("fetch", database);
  vi.stubEnv("SUPABASE_SECRET_KEY", undefined);
  vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
  h.level = "aal1";
  h.factors = [];
  h.staleReads = [];
  h.lease = null;
  h.leases = 0;
  h.enroll.mockReset().mockResolvedValue({
    data: { id: "f-new", totp: { qr_code: "<svg/>", secret: "S" } },
    error: null,
  });
  h.unenroll.mockReset().mockImplementation(async ({ factorId }) => {
    await Promise.resolve();
    h.factors = h.factors.filter((one) => one.id !== factorId);

    return { error: null };
  });
  h.refreshSession.mockReset().mockResolvedValue({ error: null });
  h.take.mockReset().mockImplementation(async () => {
    await Promise.resolve();

    if (h.lease) {
      return null;
    }

    h.leases += 1;
    h.lease = `00000000-0000-4000-8000-00000000000${h.leases}`;

    return h.lease;
  });
  h.release.mockReset().mockImplementation(async (_account, token) => {
    if (h.lease === token) {
      h.lease = null;
    }
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  for (const result of database.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

describe("AL-2671 N6 PR 1 fix round 1, R1: Core decides enrolment and removal of the operator's second factor", () => {
  it("an operator at the first level who holds a verified factor cannot enrol: 403 before any call that changes the provider", async () => {
    h.factors = [factor("f-1", "verified"), factor("f-pending", "unverified")];
    const response = await enrol();
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      reread: true,
    });
    expect(h.unenroll).not.toHaveBeenCalled();
    expect(h.enroll).not.toHaveBeenCalled();
  });

  it.each(["f-1", "f-pending"])(
    "an operator at the first level who holds a verified factor cannot remove %s: 403 before any call that changes the provider",
    async (target) => {
      h.factors = [
        factor("f-1", "verified"),
        factor("f-2", "verified"),
        factor("f-pending", "unverified"),
      ];
      const response = await remove(target);
      expect(response.status).toBe(403);
      expect(h.unenroll).not.toHaveBeenCalled();
      expect(h.take).not.toHaveBeenCalled();
    },
  );

  it("the first enrolment, with no verified factor yet, is allowed at the first level and replaces a pending one", async () => {
    h.factors = [factor("f-pending", "unverified")];
    const response = await enrol();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      factorId: "f-new",
    });
    expect(h.unenroll).toHaveBeenCalledWith({ factorId: "f-pending" });
    expect(h.enroll).toHaveBeenCalledOnce();
  });

  it("cancelling the first enrolment at the first level removes the pending factor", async () => {
    h.factors = [factor("f-pending", "unverified")];
    const response = await remove("f-pending");
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(h.factors).toEqual([]);
  });

  it("at the higher level an operator with a verified factor may add another", async () => {
    h.level = "aal2";
    h.factors = [factor("f-1", "verified")];
    const response = await enrol();
    expect(response.status).toBe(200);
    expect(h.enroll).toHaveBeenCalledOnce();
  });

  it("the last verified factor is never removed, also at the higher level: 409, the provider untouched", async () => {
    h.level = "aal2";
    h.factors = [factor("f-1", "verified")];
    const response = await remove("f-1");
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      reread: true,
    });
    expect(h.unenroll).not.toHaveBeenCalled();
    expect(verifiedLeft()).toEqual(["f-1"]);
  });

  it("an id that is not among the caller's own factors is answered exactly as one that does not exist", async () => {
    h.level = "aal2";
    h.factors = [factor("f-1", "verified"), factor("f-2", "verified")];
    const another = await remove("someone-elses-factor");
    const unknown = await remove("no-such-factor");
    expect(another.status).toBe(404);
    expect(unknown.status).toBe(404);
    await expect(another.json()).resolves.toEqual(await unknown.json());
    expect(h.unenroll).not.toHaveBeenCalled();
  });

  it.each([
    ["f-1", "f-2"],
    ["f-2", "f-1"],
  ])(
    "two removals at the same moment (%s, then %s) cannot both pass: one factor stays",
    async (first, second) => {
      h.level = "aal2";
      h.factors = [factor("f-1", "verified"), factor("f-2", "verified")];
      const answers = await Promise.all([remove(first), remove(second)]);

      const statuses = answers
        .map((answer) => answer.status)
        .sort((left, right) => left - right);

      expect(statuses).toEqual([200, 409]);
      expect(h.unenroll).toHaveBeenCalledOnce();
      expect(verifiedLeft()).toHaveLength(1);
      expect(h.lease).toBeNull();
    },
  );

  it.each([
    ["f-1", "f-2"],
    ["f-2", "f-1"],
  ])(
    "a removal of %s that read the list before %s was removed re-reads it under the lease and keeps the last factor",
    async (target, removedFirst) => {
      h.level = "aal2";
      const both = [factor("f-1", "verified"), factor("f-2", "verified")];
      h.factors = both.filter((one) => one.id !== removedFirst);
      h.staleReads = [both];
      const response = await remove(target);
      expect(response.status).toBe(409);
      expect(h.unenroll).not.toHaveBeenCalled();
      expect(verifiedLeft()).toEqual([target]);
    },
  );

  it("a removal of one of two verified factors at the higher level passes under the lease, refreshes the session and lets the lease go", async () => {
    h.level = "aal2";
    h.factors = [factor("f-1", "verified"), factor("f-2", "verified")];
    const response = await remove("f-2");
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(h.take).toHaveBeenCalledWith(OPERATOR.email);
    expect(h.release).toHaveBeenCalledOnce();
    expect(h.refreshSession).toHaveBeenCalledOnce();
    expect(verifiedLeft()).toEqual(["f-1"]);
  });
});
