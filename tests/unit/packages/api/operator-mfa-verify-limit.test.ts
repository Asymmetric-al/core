import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPOST } from "../../../../packages/api/src/operator/mfa";
import type { SignInLimitKey } from "../../../../packages/api/src/identity/sign-in-limits";

const OPERATOR = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "owner@example.test",
};

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "operator-ledger-fixture");
});

const h = vi.hoisted(() => ({
  challengeAndVerify: vi.fn(),
  take: vi.fn<
    (
      key: SignInLimitKey,
    ) => Promise<(SignInLimitKey & { window: string }) | null>
  >(),
  settle: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: OPERATOR }, error: null }),
      refreshSession: vi.fn(),
      mfa: {
        listFactors: async () => ({
          data: {
            all: [
              {
                id: "f-1",
                status: "verified",
                factor_type: "totp",
                created_at: "2026-12-01T00:00:00Z",
              },
            ],
          },
          error: null,
        }),
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: "aal1" },
          error: null,
        }),
        enroll: vi.fn(),
        challengeAndVerify: h.challengeAndVerify,
        unenroll: vi.fn(),
      },
    },
    rpc: async (fn: string) =>
      fn === "caller_is_platform_operator"
        ? { data: true, error: null }
        : { data: null, error: { code: "42883" } },
  }),
}));

const verify = (factorId = "f-1") =>
  verifyPOST(
    new Request("https://ops.example.test/api/operator/mfa/verify", {
      method: "POST",
      headers: {
        host: "ops.example.test",
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.7",
      },
      body: JSON.stringify({ factorId, code: "492039" }),
    }),
  );

const transportErrors: unknown[] = [];

beforeEach(() => {
  const lease = "00000000-0000-4000-8000-000000000001";
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          request.headers.get("authorization") !==
            "Bearer operator-ledger-fixture"
        ) {
          throw new Error("Unexpected operator ledger client");
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/audit_logs" &&
          url.searchParams.get("user_id") === `eq.${OPERATOR.id}` &&
          url.searchParams.get("action") === "eq.operator_mfa_code_refused" &&
          url.searchParams.get("tenant_id") === "is.null"
        ) {
          return Response.json([]);
        }

        if (request.method !== "POST") {
          throw new Error("Unexpected operator ledger read");
        }

        const args = z.record(z.string(), z.json()).parse(await request.json());

        if (
          url.pathname === "/rest/v1/audit_logs" &&
          args.user_id === OPERATOR.id &&
          args.action === "operator_mfa_code_refused" &&
          args.tenant_id === null
        ) {
          return Response.json(null);
        }

        if (args.p_account === OPERATOR.email) {
          if (url.pathname === "/rest/v1/rpc/take_link_issuance_lease") {
            return Response.json(lease);
          }

          if (
            url.pathname === "/rest/v1/rpc/release_link_issuance_lease" &&
            args.p_token === lease
          ) {
            return Response.json(null);
          }
        }

        const key = {
          account: z.string().parse(args.p_account),
          address: z.string().parse(args.p_address),
        };

        if (url.pathname === "/rest/v1/rpc/reserve_sign_in_attempt") {
          const reservation = await h.take(key);

          return Response.json(reservation?.window ?? null);
        }

        if (url.pathname === "/rest/v1/rpc/settle_sign_in_attempt") {
          await h.settle({ ...key, window: args.p_window }, args.p_outcome);

          return Response.json(null);
        }

        throw new Error(`Unexpected operator ledger path: ${url.pathname}`);
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );

  vi.stubEnv("SUPABASE_SECRET_KEY", undefined);
  vi.stubEnv("OPERATIONS_NAMES", "ops.example.test");
  h.challengeAndVerify.mockReset();
  h.take.mockReset().mockImplementation(async (key: SignInLimitKey) => ({
    ...key,
    window: "w-1",
  }));
  h.settle.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected operator ledger transport",
    );
  }
});

describe("AL-2671 N6 PR 1 fix round 1, R5: a refused second-factor attempt always counts", () => {
  it.each([
    ["an unknown factor", { code: "mfa_factor_not_found", status: 404 }],
    ["an unmapped refusal", { code: "validation_failed", status: 422 }],
    ["a refusal with no code", { status: 400 }],
    ["a wrong code", { code: "mfa_verification_failed", status: 422 }],
  ])(
    "%s keeps the attempt spent, settled as refused (review of pull request 2875)",
    async (_label, error) => {
      h.challengeAndVerify.mockResolvedValue({ error });
      const response = await verify();
      await expect(response.json()).resolves.toMatchObject({ ok: false });
      expect(h.take).toHaveBeenCalledOnce();
      expect(h.settle.mock.calls).toEqual([[expect.anything(), "refused"]]);
    },
  );

  it.each([
    ["a server error", { error: { status: 500 } }],
    [
      "an unreachable provider",
      { error: { status: 0, name: "AuthRetryableFetchError" } },
    ],
  ])(
    "%s gives the attempt back, since the provider did not judge it",
    async (_label, answer) => {
      h.challengeAndVerify.mockResolvedValue(answer);
      await verify();
      expect(h.settle).toHaveBeenCalledWith(
        expect.anything(),
        "provider_failed",
      );
    },
  );

  it("a provider that throws gives the attempt back", async () => {
    h.challengeAndVerify.mockRejectedValue(new TypeError("fetch failed"));
    await verify();
    expect(h.settle).toHaveBeenCalledWith(expect.anything(), "provider_failed");
  });

  it("posting made-up factor ids never reaches the provider: each is refused 404 before any attempt (D-18, addendum 1, A1/A2: the handler reads the caller's own factors first)", async () => {
    const statuses: number[] = [];

    for (let attempt = 0; attempt < 11; attempt += 1) {
      statuses.push((await verify(`made-up-${attempt}`)).status);
    }

    expect(statuses.every((status) => status === 404)).toBe(true);
    expect(h.take).not.toHaveBeenCalled();
    expect(h.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("a wrong code for the caller's own factor keeps spending attempts until Core's limit answers 429", async () => {
    h.challengeAndVerify.mockResolvedValue({
      error: { code: "mfa_verification_failed", status: 422 },
    });
    let spent = 0;
    h.take.mockImplementation(async (key: SignInLimitKey) =>
      spent++ < 10 ? { ...key, window: "w-1" } : null,
    );
    const statuses: number[] = [];

    for (let attempt = 0; attempt < 11; attempt += 1) {
      statuses.push((await verify()).status);
    }

    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect(h.settle).toHaveBeenCalledTimes(10);
    expect(
      h.settle.mock.calls.every(([, outcome]) => outcome === "refused"),
    ).toBe(true);
  });
});
