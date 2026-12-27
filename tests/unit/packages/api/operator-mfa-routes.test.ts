import { operatorRequests } from "./operator-request";
import { serverEnv } from "@asym/env";
import { z } from "zod";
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

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-operator");
});

const h = vi.hoisted(() => ({
  operator: true,
  level: "aal1",
  factors: new Array<unknown>(),
  history: new Array<unknown>(),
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
  take: vi.fn<
    (
      key: SignInLimitKey,
    ) => Promise<(SignInLimitKey & { window: string }) | null>
  >(),
  settle: vi.fn(),
}));

const providerRequests = operatorRequests({
  user: OPERATOR,
  level: () => h.level,
  readUser: h.getUser,
  factors: async () => h.factors,
  command: h.rpc,
  enroll: h.enroll,
  unenroll: h.unenroll,
  refresh: h.refreshSession,
  verify: h.challengeAndVerify,
});

const database = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const response = await providerRequests.dispatch(request);

  if (response) {
    return response;
  }

  if (new URL(request.url).origin !== serverEnv.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error("Unexpected database destination");
  }

  const { pathname, searchParams } = new URL(request.url);

  if (request.headers.get("authorization") !== "Bearer offline-operator") {
    throw new Error("Missing the operator ledger client");
  }

  if (
    pathname === "/rest/v1/audit_logs" &&
    request.method === "GET" &&
    searchParams.get("tenant_id") === "is.null" &&
    searchParams.get("user_id") === `eq.${OPERATOR.id}` &&
    searchParams.get("action") === "eq.operator_mfa_code_refused"
  ) {
    return Response.json([]);
  }

  if (request.method !== "POST") {
    throw new Error(`Unexpected operator read ${pathname}`);
  }

  const body: unknown = await request.json();

  switch (pathname) {
    case "/rest/v1/rpc/take_link_issuance_lease": {
      z.strictObject({ p_account: z.literal(OPERATOR.email) }).parse(body);

      return Response.json("00000000-0000-4000-8000-000000000001");
    }

    case "/rest/v1/rpc/release_link_issuance_lease": {
      z.strictObject({
        p_account: z.literal(OPERATOR.email),
        p_token: z.literal("00000000-0000-4000-8000-000000000001"),
      }).parse(body);

      return new Response(null, { status: 204 });
    }

    case "/rest/v1/rpc/reserve_sign_in_attempt": {
      const { p_account, p_address } = z
        .strictObject({ p_account: z.string(), p_address: z.string() })
        .parse(body);

      const answer = await h.take({ account: p_account, address: p_address });

      return Response.json(answer === null ? null : answer.window);
    }

    case "/rest/v1/rpc/settle_sign_in_attempt": {
      const { p_account, p_address, p_window, p_outcome } = z
        .strictObject({
          p_account: z.string(),
          p_address: z.string(),
          p_window: z.string(),
          p_outcome: z.enum(["accepted", "refused", "provider_failed"]),
        })
        .parse(body);

      await h.settle(
        { account: p_account, address: p_address, window: p_window },
        p_outcome,
      );

      return new Response(null, { status: 204 });
    }

    case "/rest/v1/audit_logs": {
      z.strictObject({
        tenant_id: z.null(),
        user_id: z.literal(OPERATOR.id),
        action: z.literal("operator_mfa_code_refused"),
        resource_type: z.literal("operator_mfa"),
        details: z.strictObject({}),
        ip_address: z.literal(VISITOR),
      }).parse(body);

      return new Response(null, { status: 201 });
    }

    default: {
      throw new Error(`Unexpected operator command ${pathname}`);
    }
  }
});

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
  vi.stubGlobal("fetch", database);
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

  logged.length = 0;

  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logged.push(args);
    });
  }
});

afterEach(async () => {
  try {
    await providerRequests.settle();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }

  for (const result of database.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

const neverLogged = (...secrets: string[]) => {
  const text = JSON.stringify(logged);

  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
};

describe("AL-2671 N6 PR 1, invariant 4: the operator's second factor runs on the server (moved in fix round 1, R7: every request comes from the operations host, and the code check counts in the operator's own bucket)", () => {
  it("answers the factor state read now from the provider, uncached", async () => {
    const response = await providerRequests.handle(readState)(
      get("/api/operator/mfa"),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      kind: "challenge",
      factorIds: ["f-1"],
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("answers the area only at aal2 with the operator's own session confirmed", async () => {
    h.level = "aal2";

    const response = await providerRequests.handle(readState)(
      get("/api/operator/mfa"),
    );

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

    const response = await providerRequests.handle(readState)(
      get("/api/operator/mfa"),
    );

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

    const response = await providerRequests.handle(readState)(
      get("/api/operator/mfa"),
    );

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
    expect(
      (await providerRequests.handle(readState)(get("/api/operator/mfa")))
        .status,
    ).toBe(401);
    h.operator = false;
    expect(
      (await providerRequests.handle(readState)(get("/api/operator/mfa")))
        .status,
    ).toBe(404);
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("enrolment answers the new factor's QR and key uncached, and never logs the key or the URI", async () => {
    h.factors = [];

    const response = await providerRequests.handle(enrolPOST)(
      post("/api/operator/mfa/enrol", {}),
    );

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
      const response = await providerRequests.handle(verifyPOST)(
        post("/api/operator/mfa/verify", { factorId: "f-1", code }),
      );

      expect(response.status, code).toBe(400);
    }

    expect(h.take).not.toHaveBeenCalled();
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("verifies the owner's existing factor in one provider call under Core's limit on the visitor's address, forwarding that address, and gives the attempt back (D-18, addendum 1, A1: the forwarding fetch is wrapped by the request's deadline)", async () => {
    const response = await providerRequests.handle(verifyPOST)(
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

    expect(providerRequests.forwarded).toEqual([VISITOR]);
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

    const response = await providerRequests.handle(verifyPOST)(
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

    const response = await providerRequests.handle(verifyPOST)(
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
    const response = await providerRequests.handle(verifyPOST)(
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

    const response = await providerRequests.handle(removePOST)(
      post("/api/operator/mfa/remove", { factorId: "f-3" }),
    );

    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(h.unenroll).toHaveBeenCalledWith({ factorId: "f-3" });
    expect(h.refreshSession).toHaveBeenCalledOnce();
  });

  it("AL-2910: the platform history answers a signed-out request 401 and a person who is not on the operator list 404, at aal2 as well, and reads no history", async () => {
    h.level = "aal2";
    h.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });

    const signedOut = await providerRequests.handle(readHistory)(
      get("/api/operator/history"),
    );

    expect(signedOut.status).toBe(401);
    h.operator = false;

    const notListed = await providerRequests.handle(readHistory)(
      get("/api/operator/history"),
    );

    expect(notListed.status).toBe(404);
    expect(h.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "caller_is_platform_operator",
    ]);
  });

  it("the platform history is read on the server only at aal2", async () => {
    const below = await providerRequests.handle(readHistory)(
      get("/api/operator/history"),
    );

    await expect(below.json()).resolves.toEqual({ kind: "refused" });
    expect(h.rpc).not.toHaveBeenCalledWith("platform_eve_history", {
      p_limit: 50,
    });
    h.level = "aal2";

    const at = await providerRequests.handle(readHistory)(
      get("/api/operator/history"),
    );

    expect(at.headers.get("cache-control")).toContain("no-store");
    await expect(at.json()).resolves.toEqual({ kind: "rows", rows: [] });
    expect(h.rpc).toHaveBeenCalledWith("platform_eve_history", {
      p_limit: 50,
    });
  });
});
