import type { SignInLimitKey } from "../../../../packages/api/src/identity/sign-in-limits";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET as readHistory } from "../../../../packages/api/src/operator/history";
import {
  GET as readState,
  enrolPOST,
  removePOST,
  verifyPOST,
} from "../../../../packages/api/src/operator/mfa";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const URI = `otpauth://totp/Asym%20operations:owner?secret=${SECRET}`;
const CODE = "492039";

const OPERATOR = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "owner@example.test",
};

const FACTOR = {
  id: "f-1",
  friendly_name: "Authenticator",
  factor_type: "totp",
  status: "verified",
  created_at: "2026-11-26T10:00:00Z",
};

const h = vi.hoisted(() => ({
  operator: true,
  level: "aal1",
  factors: [] as unknown[],
  history: [] as unknown[],
  challengeAndVerify: vi.fn(),
  enroll: vi.fn(),
  unenroll: vi.fn(),
  refreshSession: vi.fn(),
  getUser: vi.fn(),
  rpc: vi.fn<
    (fn: string) => Promise<{
      data: boolean | unknown[] | { operator_id: string } | null;
      error: { code: string; message?: string } | null;
    }>
  >(),
  take: vi.fn(),
  settle: vi.fn(),
  transport: vi.fn<(transport: { fetch?: typeof fetch }) => void>(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async (
    _scope: unknown,
    transport: { fetch?: typeof fetch },
  ) => {
    h.transport(transport);

    return {
      auth: {
        getUser: h.getUser,
        refreshSession: h.refreshSession,
        mfa: {
          listFactors: async () => ({
            data: { all: h.factors },
            error: null,
          }),
          getAuthenticatorAssuranceLevel: async () => ({
            data: { currentLevel: h.level },
            error: null,
          }),
          enroll: h.enroll,
          challengeAndVerify: h.challengeAndVerify,
          unenroll: h.unenroll,
        },
      },
      rpc: h.rpc,
    };
  },
}));

vi.mock("../../../../packages/api/src/identity/sign-in-limits", () => ({
  takeSignInAttempt: h.take,
  settleSignInAttempt: h.settle,
}));

vi.mock("../../../../packages/api/src/identity/protected-links", () => ({
  takeLinkIssuanceLease: async () => "00000000-0000-4000-8000-000000000001",
  releaseLinkIssuanceLease: async () => undefined,
}));

vi.mock("../../../../packages/api/src/identity/operator-code-ledger", () => ({
  operatorCodesLeft: async () => true,
  recordRefusedCode: async () => undefined,
}));

const VISITOR = "198.51.100.7";
const OPS = "ops.example.test";

function post(path: string, body: unknown) {
  return new Request(`https://${OPS}${path}`, {
    method: "POST",
    headers: {
      host: OPS,
      "content-type": "application/json",
      "x-forwarded-for": VISITOR,
    },
    body: JSON.stringify(body),
  });
}

function get(path: string) {
  return new Request(`https://${OPS}${path}`, {
    headers: { host: OPS, "x-forwarded-for": VISITOR },
  });
}

const logged: unknown[][] = [];

beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "unit-only-forwarding");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("OPERATIONS_NAMES", OPS);
  h.operator = true;
  h.level = "aal1";
  h.factors = [FACTOR];
  h.history = [];
  h.challengeAndVerify.mockReset().mockResolvedValue({ error: null });
  h.enroll.mockReset().mockResolvedValue({
    data: { id: "f-2", totp: { qr_code: "<svg/>", secret: SECRET, uri: URI } },
    error: null,
  });
  h.unenroll.mockReset().mockResolvedValue({ error: null });
  h.refreshSession.mockReset().mockResolvedValue({ error: null });
  h.getUser.mockReset().mockImplementation(async () => ({
    data: { user: OPERATOR },
    error: null,
  }));
  h.rpc.mockReset().mockImplementation(async (fn: string) => {
    if (fn === "caller_is_platform_operator") {
      return { data: h.operator, error: null };
    }

    if (fn === "platform_operator_session") {
      return { data: { operator_id: OPERATOR.id }, error: null };
    }

    if (fn === "platform_eve_history") {
      return { data: h.history, error: null };
    }

    return { data: null, error: { code: "42883" } };
  });
  h.take.mockReset().mockImplementation(async (key: SignInLimitKey) => ({
    ...key,
    window: "w-1",
  }));
  h.settle.mockReset().mockResolvedValue(undefined);
  h.transport.mockReset();
  logged.length = 0;

  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logged.push(args);
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const neverLogged = (...secrets: string[]) => {
  const text = JSON.stringify(logged);

  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
};

describe("AL-2671 N6 PR 1, invariant 4: the operator's second factor runs on the server (moved in fix round 1, R7: every request comes from the operations host, and the code check counts in the operator's own bucket)", () => {
  it("answers the factor state read now from the provider, uncached", async () => {
    const response = await readState(get("/api/operator/mfa"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      kind: "challenge",
      factorIds: ["f-1"],
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("answers the area only at aal2 with the operator's own session confirmed", async () => {
    h.level = "aal2";
    const response = await readState(get("/api/operator/mfa"));
    await expect(response.json()).resolves.toEqual({
      kind: "area",
      factors: [
        {
          id: "f-1",
          friendlyName: "Authenticator",
          createdAt: "2026-11-26T10:00:00Z",
        },
      ],
    });
  });

  it("answers a failure, never the area or a refusal, when the operator session check cannot answer at aal2", async () => {
    h.level = "aal2";
    const base = h.rpc.getMockImplementation();
    assert.isDefined(base);

    h.rpc.mockImplementation(async (fn: string) =>
      fn === "platform_operator_session"
        ? {
            data: null,
            error: { code: "08006", message: "connection failure" },
          }
        : await base(fn),
    );
    const response = await readState(get("/api/operator/mfa"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toEqual({
      kind: "failed",
      message: "Something went wrong. Try again.",
    });
  });

  it("answers a failure, never the area or a refusal, when the operator session's user lookup cannot answer at aal2", async () => {
    h.level = "aal2";
    const answer = h.getUser.getMockImplementation();
    assert.isDefined(answer);

    h.getUser.mockImplementationOnce(answer).mockResolvedValueOnce({
      data: { user: null },
      error: new AuthRetryableFetchError("Service Unavailable", 503),
    });
    const response = await readState(get("/api/operator/mfa"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toEqual({
      kind: "failed",
      message: "Something went wrong. Try again.",
    });
    expect(h.rpc).not.toHaveBeenCalledWith("platform_operator_session");
  });

  it("answers a signed-out request 401 and a person who is not an operator 404, reading no factor", async () => {
    h.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect((await readState(get("/api/operator/mfa"))).status).toBe(401);
    h.operator = false;
    expect((await readState(get("/api/operator/mfa"))).status).toBe(404);
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("enrolment answers the new factor's QR and key uncached, and never logs the key or the URI", async () => {
    h.factors = [];
    const response = await enrolPOST(post("/api/operator/mfa/enrol", {}));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      factorId: "f-2",
      qrCode: "<svg/>",
      secret: SECRET,
    });
    neverLogged(SECRET, URI);
  });

  it("refuses a code that is not six digits before any attempt or provider call", async () => {
    for (const code of ["12345", "1234567", "12a456", ""]) {
      const response = await verifyPOST(
        post("/api/operator/mfa/verify", { factorId: "f-1", code }),
      );

      expect(response.status, code).toBe(400);
    }

    expect(h.take).not.toHaveBeenCalled();
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("verifies the owner's existing factor in one provider call under Core's limit on the visitor's address, forwarding that address, and gives the attempt back (D-18, addendum 1, A1: the forwarding fetch is wrapped by the request's deadline)", async () => {
    const response = await verifyPOST(
      post("/api/operator/mfa/verify", { factorId: "f-1", code: CODE }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(h.take).toHaveBeenCalledWith({
      account: `operator-totp:${OPERATOR.id}`,
      address: `operator-totp:${VISITOR}`,
    });
    expect(h.challengeAndVerify).toHaveBeenCalledExactlyOnceWith({
      factorId: "f-1",
      code: CODE,
    });

    const sent = h.transport.mock.calls.at(-1)?.[0].fetch;
    assert.isDefined(sent);

    const forwarded: string[] = [];

    const provider: typeof fetch = async (input, init) => {
      const headers = new Headers(
        input instanceof Request ? input.headers : init?.headers,
      );

      const visitor = headers.get("sb-forwarded-for");

      if (visitor !== null) {
        forwarded.push(visitor);
      }

      return Response.json({});
    };

    vi.stubGlobal("fetch", provider);
    await sent("https://example.supabase.co/auth/v1/user");
    expect(forwarded).toEqual([VISITOR]);
    expect(h.settle).toHaveBeenCalledWith(
      expect.objectContaining({ address: `operator-totp:${VISITOR}` }),
      "accepted",
    );
    neverLogged(CODE);
  });

  it("a wrong code keeps the attempt spent and answers the fixed text, never the provider's", async () => {
    h.challengeAndVerify.mockResolvedValue({
      error: { code: "mfa_verification_failed", message: "Invalid TOTP code" },
    });

    const response = await verifyPOST(
      post("/api/operator/mfa/verify", { factorId: "f-1", code: CODE }),
    );

    const body: unknown = await response.json();
    expect(body).toMatchObject({ ok: false, mismatch: true });
    expect(JSON.stringify(body)).not.toContain("Invalid TOTP code");
    expect(h.settle).toHaveBeenCalledWith(
      expect.objectContaining({ address: `operator-totp:${VISITOR}` }),
      "refused",
    );
    neverLogged(CODE);
  });

  it("a spent limit answers the rate-limit text with 429 and no provider call", async () => {
    h.take.mockResolvedValue(null);

    const response = await verifyPOST(
      post("/api/operator/mfa/verify", { factorId: "f-1", code: CODE }),
    );

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      message:
        "Too many attempts from this network. Wait a minute, then enter a new code.",
    });
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("an unknown visitor address answers 503 with no provider call", async () => {
    const response = await verifyPOST(
      new Request(`https://${OPS}/api/operator/mfa/verify`, {
        method: "POST",
        headers: { host: OPS, "content-type": "application/json" },
        body: JSON.stringify({ factorId: "f-1", code: CODE }),
      }),
    );

    expect(response.status).toBe(503);
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("removal unenrols the factor and refreshes the session on the server", async () => {
    h.level = "aal2";
    h.factors = [FACTOR, { ...FACTOR, id: "f-3" }];

    const response = await removePOST(
      post("/api/operator/mfa/remove", { factorId: "f-3" }),
    );

    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(h.unenroll).toHaveBeenCalledWith({ factorId: "f-3" });
    expect(h.refreshSession).toHaveBeenCalledOnce();
  });

  it("the platform history is read on the server only at aal2", async () => {
    const below = await readHistory(get("/api/operator/history"));
    await expect(below.json()).resolves.toEqual({ kind: "refused" });
    expect(h.rpc).not.toHaveBeenCalledWith("platform_eve_history", {
      p_limit: 50,
    });
    h.level = "aal2";
    const at = await readHistory(get("/api/operator/history"));
    expect(at.headers.get("cache-control")).toContain("no-store");
    await expect(at.json()).resolves.toEqual({ kind: "rows", rows: [] });
    expect(h.rpc).toHaveBeenCalledWith("platform_eve_history", {
      p_limit: 50,
    });
  });
});
