import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readHistory } from "../../../../packages/api/src/operator/history";
import {
  GET as readState,
  enrolPOST,
  removePOST,
  verifyPOST,
} from "../../../../packages/api/src/operator/mfa";
import type { SignInLimitKey } from "../../../../packages/api/src/identity/sign-in-limits";

const OPERATOR = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "owner@example.test",
};

const OPS = "ops.example.test";
const VISITOR = "198.51.100.7";

const h = vi.hoisted(() => ({
  user: null as typeof OPERATOR | null,
  listFactors: vi.fn(),
  take: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: h.user }, error: null }),
      refreshSession: vi.fn(),
      mfa: {
        listFactors: h.listFactors,
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: "aal1" },
          error: null,
        }),
        enroll: vi.fn(),
        challengeAndVerify: async () => ({ error: null }),
        unenroll: vi.fn(),
      },
    },
    rpc: async (fn: string) =>
      fn === "caller_is_platform_operator"
        ? { data: true, error: null }
        : { data: null, error: { code: "42883" } },
  }),
}));

vi.mock("../../../../packages/api/src/identity/sign-in-limits", () => ({
  takeSignInAttempt: h.take,
  settleSignInAttempt: async () => undefined,
}));

vi.mock("../../../../packages/api/src/identity/protected-links", () => ({
  takeLinkIssuanceLease: async () => "00000000-0000-4000-8000-000000000001",
  releaseLinkIssuanceLease: async () => undefined,
}));

vi.mock("../../../../packages/api/src/identity/operator-code-ledger", () => ({
  operatorCodesLeft: async () => true,
  recordRefusedCode: async () => undefined,
}));

vi.mock("../../../../packages/api/src/auth/auth-links", () => ({
  visitorForwardingFetch: () => undefined,
}));

function call(
  path: string,
  init: { host?: string; headers?: Record<string, string>; body?: string },
) {
  const host = init.host ?? OPS;

  return new Request(`https://${host}${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    headers: {
      host,
      "content-type": "application/json",
      "x-forwarded-for": VISITOR,
      ...init.headers,
    },
    body: init.body,
  });
}

const HANDLERS = [
  [
    "state",
    (init: Parameters<typeof call>[1]) =>
      readState(call("/api/operator/mfa", init)),
  ],
  [
    "history",
    (init: Parameters<typeof call>[1]) =>
      readHistory(call("/api/operator/history", init)),
  ],
  [
    "enrol",
    (init: Parameters<typeof call>[1]) =>
      enrolPOST(call("/api/operator/mfa/enrol", { body: "{}", ...init })),
  ],
  [
    "verify",
    (init: Parameters<typeof call>[1]) =>
      verifyPOST(
        call("/api/operator/mfa/verify", {
          body: JSON.stringify({ factorId: "f-1", code: "492039" }),
          ...init,
        }),
      ),
  ],
  [
    "remove",
    (init: Parameters<typeof call>[1]) =>
      removePOST(
        call("/api/operator/mfa/remove", {
          body: JSON.stringify({ factorId: "f-1" }),
          ...init,
        }),
      ),
  ],
] as const;

beforeEach(() => {
  h.user = OPERATOR;
  h.listFactors
    .mockReset()
    .mockResolvedValue({ data: { all: [] }, error: null });
  h.take.mockReset().mockImplementation(async (key: SignInLimitKey) => ({
    ...key,
    window: "w-1",
  }));
  vi.stubEnv("OPERATIONS_NAMES", OPS);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2671 N6 PR 1 fix round 1, R7: the operator's second-factor routes", () => {
  it("(a) the code check counts in buckets of its own, never the sign-in route's", async () => {
    h.listFactors.mockResolvedValue({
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
    });
    await HANDLERS[3][1]({});
    expect(h.take).toHaveBeenCalledWith({
      account: `operator-totp:${OPERATOR.id}`,
      address: `operator-totp:${VISITOR}`,
    });
  });

  it.each(HANDLERS)(
    "(b) %s answers 404 on a host that is not an operations name, reading no factor",
    async (_name, handler) => {
      const response = await handler({ host: "unlisted.example.test" });
      expect(response.status).toBe(404);
      expect(h.listFactors).not.toHaveBeenCalled();
      expect(h.take).not.toHaveBeenCalled();
    },
  );

  it.each(HANDLERS)(
    "(b) %s answers 404 to a request carrying the front's or a page scope's headers",
    async (_name, handler) => {
      for (const headers of [
        { "x-asym-front-stamp": "v2.anything" },
        { "x-asym-tenant": "00000000-0000-0000-0000-000000000001" },
      ]) {
        const response = await handler({ headers });
        expect(response.status, JSON.stringify(headers)).toBe(404);
      }

      expect(h.listFactors).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["verify", "/api/operator/mfa/verify", verifyPOST],
    ["remove", "/api/operator/mfa/remove", removePOST],
  ] as const)(
    "(b) %s reads the session before it judges the body: signed out answers 401, not 400",
    async (_name, path, handler) => {
      h.user = null;
      const response = await handler(call(path, { body: "not json" }));
      expect(response.status).toBe(401);
    },
  );
});
