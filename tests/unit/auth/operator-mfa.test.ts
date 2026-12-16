import type { Json } from "@asym/database/types";
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from "@supabase/supabase-js";
import { assert, afterEach, describe, expect, it, vi } from "vitest";

import {
  confirmOperatorSession,
  OPERATOR_MFA_MESSAGES,
  operatorMfaFailure,
  readFactorState,
  removeFactor,
  enrolFactor,
  verifyCode,
} from "../../../packages/auth/operator-mfa";
import type {
  OperatorMfaClient,
  OperatorMfaError,
} from "../../../packages/auth/operator-mfa";

const USER = "00000000-0000-4000-8000-0000000000a1";

type Factor = {
  id: string;
  friendly_name?: string;
  factor_type: string;
  status: "verified" | "unverified";
  created_at: string;
  updated_at: string;
};

function factor(
  id: string,
  status: Factor["status"] = "verified",
  factorType = "totp",
): Factor {
  return {
    id,
    friendly_name: `Authenticator ${id}`,
    factor_type: factorType,
    status,
    created_at: `2026-11-2${id.length % 9}T10:00:00Z`,
    updated_at: "2026-11-26T10:00:00Z",
  };
}

function fakeClient(
  options: {
    factors?: Factor[][];
    levels?: string[];
    rpc?: { data: Json; error: { code?: string; message?: string } | null };
    enroll?: {
      data: null;
      error: { code?: string; status?: number } | null;
    }[];
    verify?: { code?: string; status?: number } | null;
    unenroll?: { code?: string; status?: number } | null;
    listError?: { code?: string; status?: number } | null;
    user?: { id: string } | null;
    userError?: OperatorMfaError;
  } = {},
) {
  const calls: string[] = [];
  const factorReads = [...(options.factors ?? [[]])];
  const levels = [...(options.levels ?? ["aal1"])];
  const enrolAnswers = [...(options.enroll ?? [])];

  const client = {
    auth: {
      getUser: vi.fn(async () => {
        calls.push("getUser");

        if (options.userError) {
          return { data: { user: null }, error: options.userError };
        }

        const user = options.user === undefined ? { id: USER } : options.user;

        return { data: { user }, error: null };
      }),
      refreshSession: vi.fn<OperatorMfaClient["auth"]["refreshSession"]>(
        async () => {
          calls.push("refreshSession");

          return { data: {}, error: null };
        },
      ),
      mfa: {
        listFactors: vi.fn(async () => {
          calls.push("listFactors");

          if (options.listError) {
            return { data: null, error: options.listError };
          }

          const all =
            factorReads.length > 1 ? factorReads.shift() : factorReads[0];

          assert.isDefined(all);

          return {
            data: {
              all,
              totp: all.filter(
                (f) => f.factor_type === "totp" && f.status === "verified",
              ),
            },
            error: null,
          };
        }),
        getAuthenticatorAssuranceLevel: vi.fn(async () => {
          calls.push("getAuthenticatorAssuranceLevel");
          const currentLevel = levels.length > 1 ? levels.shift() : levels[0];
          assert.isDefined(currentLevel);

          return {
            data: {
              currentLevel,
              nextLevel: "aal2",
              currentAuthenticationMethods: [],
            },
            error: null,
          };
        }),
        enroll: vi.fn(async (params: unknown) => {
          calls.push(`enroll:${JSON.stringify(params)}`);

          return (
            enrolAnswers.shift() ?? {
              data: {
                id: "new-factor",
                type: "totp",
                totp: {
                  qr_code: "data:image/svg+xml;utf-8,<svg></svg>",
                  secret: "TESTSECRETNOTREAL",
                  uri: "otpauth://totp/x",
                },
              },
              error: null,
            }
          );
        }),
        challengeAndVerify: vi.fn(async (params: unknown) => {
          calls.push(`challengeAndVerify:${JSON.stringify(params)}`);

          return options.verify
            ? { data: null, error: options.verify }
            : { data: {}, error: null };
        }),
        unenroll: vi.fn(async (params: { factorId: string }) => {
          calls.push(`unenroll:${params.factorId}`);

          return options.unenroll
            ? { data: null, error: options.unenroll }
            : { data: { id: params.factorId }, error: null };
        }),
      },
    },
    rpc: vi.fn(async (fn: string) => {
      calls.push(`rpc:${fn}`);

      return options.rpc ?? { data: { operator_id: USER }, error: null };
    }),
  };

  return { client, calls, raw: client };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AL-2675 WP2c part 2a, T4: the factor state, in strict order", () => {
  it("offers enrolment with no verified TOTP factor; at aal2 it refreshes the session first and never asks the database", async () => {
    const { client, calls } = fakeClient({
      factors: [[factor("u1", "unverified")], [factor("u1", "unverified")]],
      levels: ["aal2", "aal1"],
    });

    await expect(readFactorState(client)).resolves.toEqual({ kind: "enrol" });
    expect(calls).toEqual([
      "listFactors",
      "getAuthenticatorAssuranceLevel",
      "refreshSession",
      "listFactors",
      "getAuthenticatorAssuranceLevel",
    ]);
  });

  it("still offers only enrolment if the level stays aal2 after the refresh", async () => {
    const { client, calls } = fakeClient({ factors: [[]], levels: ["aal2"] });
    await expect(readFactorState(client)).resolves.toEqual({ kind: "enrol" });
    expect(calls).not.toContain("rpc:platform_operator_session");
  });

  it("offers enrolment at aal1 with no verified factor without refreshing", async () => {
    const { client, calls } = fakeClient({
      factors: [[factor("p1", "verified", "phone")]],
    });

    await expect(readFactorState(client)).resolves.toEqual({ kind: "enrol" });
    expect(calls).not.toContain("refreshSession");
  });

  it("asks for the challenge when a verified TOTP factor exists and the level is not aal2", async () => {
    const { client, calls } = fakeClient({
      factors: [[factor("v1"), factor("v22"), factor("u1", "unverified")]],
      levels: ["aal1"],
    });

    await expect(readFactorState(client)).resolves.toEqual({
      kind: "challenge",
      factorIds: ["v1", "v22"],
    });
    expect(calls).not.toContain("rpc:platform_operator_session");
  });

  it("shows the area only with a verified factor, aal2 and the database's confirmation", async () => {
    const { client, calls } = fakeClient({
      factors: [[factor("v1"), factor("u1", "unverified")]],
      levels: ["aal2"],
    });

    await expect(readFactorState(client)).resolves.toEqual({
      kind: "area",
      factors: [
        {
          id: "v1",
          friendlyName: "Authenticator v1",
          createdAt: factor("v1").created_at,
        },
      ],
    });
    expect(calls).toContain("rpc:platform_operator_session");
  });

  it.each([
    ["refuses", { data: null, error: { code: "42501", message: "x" } }],
    [
      "names another login",
      { data: { operator_id: "someone-else" }, error: null },
    ],
    ["answers nothing", { data: null, error: null }],
  ])(
    "reports the refusal, never the area, when the database %s",
    async (_label, rpc) => {
      const { client } = fakeClient({
        factors: [[factor("v1")]],
        levels: ["aal2"],
        rpc,
      });

      await expect(readFactorState(client)).resolves.toEqual({
        kind: "refused",
      });
    },
  );

  it.each([
    [
      "answers a connection failure",
      { data: null, error: { code: "08006", message: "connection failure" } },
    ],
    [
      "answers an error with no code",
      { data: null, error: { message: "upstream unavailable" } },
    ],
  ])(
    "reports a failure, never the refusal, when the operator check %s",
    async (_label, rpc) => {
      const { client } = fakeClient({
        factors: [[factor("v1")]],
        levels: ["aal2"],
        rpc,
      });

      await expect(readFactorState(client)).resolves.toEqual({
        kind: "failed",
        message: OPERATOR_MFA_MESSAGES.generic,
      });
    },
  );

  it("reports a failure, never the refusal, when the operator check throws", async () => {
    const { client, raw } = fakeClient({
      factors: [[factor("v1")]],
      levels: ["aal2"],
    });

    raw.rpc.mockRejectedValueOnce(new Error("fetch failed"));
    await expect(readFactorState(client)).resolves.toEqual({
      kind: "failed",
      message: OPERATOR_MFA_MESSAGES.generic,
    });
  });

  it("reports a failure, never the refusal, when the user lookup cannot answer", async () => {
    const { client, calls } = fakeClient({
      factors: [[factor("v1")]],
      levels: ["aal2"],
      userError: new AuthRetryableFetchError("fetch failed", 0),
    });

    await expect(readFactorState(client)).resolves.toEqual({
      kind: "failed",
      message: OPERATOR_MFA_MESSAGES.generic,
    });
    expect(calls).not.toContain("rpc:platform_operator_session");
  });

  it("still reports the refusal when the user lookup finds no session", async () => {
    const { client } = fakeClient({
      factors: [[factor("v1")]],
      levels: ["aal2"],
      userError: new AuthSessionMissingError(),
    });

    await expect(readFactorState(client)).resolves.toEqual({ kind: "refused" });
  });

  it("reports a fixed message when the factor list cannot be read", async () => {
    const { client } = fakeClient({
      listError: { code: "unexpected_failure", status: 500 },
    });

    await expect(readFactorState(client)).resolves.toEqual({
      kind: "failed",
      message: OPERATOR_MFA_MESSAGES.generic,
    });
  });
});

describe("AL-2675 WP2c part 2a, T4: enrolment", () => {
  it("enrols with a dated name and the operations issuer, and removes nothing itself (D-18, addendum 1, A1: removing pending factors moved into the routes' serialized section, pinned in operator-mfa-section and operator-mfa-guards)", async () => {
    const { client, calls } = fakeClient({
      factors: [
        [
          factor("u1", "unverified"),
          factor("v1"),
          factor("u2", "unverified"),
          factor("p1", "unverified", "phone"),
        ],
      ],
    });

    const result = await enrolFactor(
      client,
      new Date("2026-11-26T13:05:09.987Z"),
    );

    expect(result).toEqual({
      ok: true,
      factorId: "new-factor",
      qrCode: "data:image/svg+xml;utf-8,<svg></svg>",
      secret: "TESTSECRETNOTREAL",
    });
    expect(calls).toEqual([
      `enroll:${JSON.stringify({ factorType: "totp", friendlyName: "Authenticator 2026-11-26 13:05:09 UTC", issuer: "Asym operations" })}`,
    ]);
  });

  it("retries once with (2) on a name conflict", async () => {
    const { client, calls } = fakeClient({
      enroll: [
        {
          data: null,
          error: { code: "mfa_factor_name_conflict", status: 422 },
        },
      ],
    });

    const result = await enrolFactor(client, new Date("2026-11-26T13:05:09Z"));
    expect(result.ok).toBe(true);
    expect(calls.filter((call) => call.startsWith("enroll:"))).toEqual([
      `enroll:${JSON.stringify({ factorType: "totp", friendlyName: "Authenticator 2026-11-26 13:05:09 UTC", issuer: "Asym operations" })}`,
      `enroll:${JSON.stringify({ factorType: "totp", friendlyName: "Authenticator 2026-11-26 13:05:09 UTC (2)", issuer: "Asym operations" })}`,
    ]);
  });

  it("asks the person to try again in a minute after a second name conflict", async () => {
    const conflict = {
      data: null,
      error: { code: "mfa_factor_name_conflict", status: 422 },
    };

    const { client } = fakeClient({ enroll: [conflict, conflict] });
    await expect(enrolFactor(client)).resolves.toEqual({
      ok: false,
      message: "Try again in a minute.",
      reread: false,
      mismatch: false,
    });
  });

  it.each([
    ["mfa_totp_enroll_not_enabled", OPERATOR_MFA_MESSAGES.switchedOff],
    ["too_many_enrolled_mfa_factors", OPERATOR_MFA_MESSAGES.tooMany],
    ["something_new", OPERATOR_MFA_MESSAGES.generic],
  ])(
    "maps an enrolment refusal %s to its fixed text",
    async (code, message) => {
      const { client } = fakeClient({
        enroll: [{ data: null, error: { code, status: 422 } }],
      });

      await expect(enrolFactor(client)).resolves.toEqual({
        ok: false,
        message,
        reread: false,
        mismatch: false,
      });
    },
  );
});

describe("AL-2675 WP2c part 2a, T4: the fixed messages", () => {
  it("uses the brief's exact copy", () => {
    expect(OPERATOR_MFA_MESSAGES).toEqual({
      mismatch:
        "That code did not match. Check that your device's clock is right and enter the current code.",
      expired: "Enter a new code.",
      network: "Your network changed during verification. Enter a new code.",
      rateLimited:
        "Too many attempts from this network. Wait a minute, then enter a new code.",
      switchedOff:
        "Two-step sign-in is switched off for this project. Ask the release owner to switch on TOTP.",
      tooMany:
        "This account has the most authenticators allowed. Remove one first.",
      nameConflict: "Try again in a minute.",
      rejected:
        "A security check refused this code. Wait a few minutes, then enter a new code. If it happens again, ask the release owner.",
      generic: "Something went wrong. Try again.",
    });
  });

  it.each([
    [{ code: "mfa_verification_failed", status: 422 }, "mismatch", true],
    [{ code: "mfa_verification_rejected", status: 403 }, "rejected", false],
    [{ code: "mfa_challenge_expired", status: 422 }, "expired", false],
    [{ code: "mfa_ip_address_mismatch", status: 422 }, "network", false],
    [{ code: "over_request_rate_limit", status: 429 }, "rateLimited", false],
    [{ status: 429 }, "rateLimited", false],
    [
      { code: "mfa_totp_enroll_not_enabled", status: 422 },
      "switchedOff",
      false,
    ],
    [
      { code: "mfa_totp_verify_not_enabled", status: 422 },
      "switchedOff",
      false,
    ],
    [{ code: "too_many_enrolled_mfa_factors", status: 422 }, "tooMany", false],
    [{ code: "mfa_factor_name_conflict", status: 422 }, "nameConflict", false],
    [{ code: "unexpected_failure", status: 500 }, "generic", false],
    [{ message: "Auth's own words: secret ABCD" }, "generic", false],
  ] as const)(
    "maps %j to %s, and calls only a wrong code a mismatch (R4)",
    (failure, key, mismatch) => {
      expect(operatorMfaFailure(failure)).toEqual({
        ok: false,
        message: OPERATOR_MFA_MESSAGES[key],
        reread: false,
        mismatch,
      });
    },
  );

  it("re-reads the state on insufficient_aal instead of showing a message", () => {
    expect(
      operatorMfaFailure({ code: "insufficient_aal", status: 403 }),
    ).toEqual({ ok: false, message: "", reread: true, mismatch: false });
  });
});

describe("AL-2675 WP2c part 2a, T4: verification, removal and the database's confirmation", () => {
  it("verifies a code through challengeAndVerify on the browser's Auth client", async () => {
    const { client, calls } = fakeClient();
    await expect(verifyCode("v1", "123456", client)).resolves.toEqual({
      ok: true,
    });
    expect(calls).toEqual([
      `challengeAndVerify:${JSON.stringify({ factorId: "v1", code: "123456" })}`,
    ]);
  });

  it("maps a refused code to the fixed text", async () => {
    const { client } = fakeClient({
      verify: { code: "mfa_verification_failed", status: 422 },
    });

    await expect(verifyCode("v1", "000000", client)).resolves.toEqual({
      ok: false,
      message: OPERATOR_MFA_MESSAGES.mismatch,
      reread: false,
      mismatch: true,
    });
  });

  it("removes a factor, then refreshes the session at once", async () => {
    const { client, calls } = fakeClient();
    await expect(removeFactor("v2", client)).resolves.toEqual({ ok: true });
    expect(calls).toEqual(["unenroll:v2", "refreshSession"]);
  });

  it("does not refresh when the removal is refused", async () => {
    const { client, calls } = fakeClient({
      unenroll: { code: "insufficient_aal", status: 403 },
    });

    await expect(removeFactor("v2", client)).resolves.toEqual({
      ok: false,
      message: "",
      reread: true,
      mismatch: false,
    });
    expect(calls).toEqual(["unenroll:v2"]);
  });

  it("asks for a fresh read, never a second removal, when the factor went but the session refresh failed (B2)", async () => {
    const { client, calls, raw } = fakeClient();
    raw.auth.refreshSession.mockResolvedValueOnce({
      error: { code: "unexpected_failure", status: 500 },
    });
    await expect(removeFactor("v2", client)).resolves.toEqual({
      ok: false,
      message: OPERATOR_MFA_MESSAGES.generic,
      reread: true,
      mismatch: false,
    });
    expect(calls).toEqual(["unenroll:v2"]);
  });

  it("F2: asks for a fresh read when the factor went and the session refresh throws", async () => {
    const { client, calls, raw } = fakeClient();
    raw.auth.refreshSession.mockRejectedValueOnce(new Error("network down"));
    await expect(removeFactor("v2", client)).resolves.toEqual({
      ok: false,
      message: OPERATOR_MFA_MESSAGES.generic,
      reread: true,
      mismatch: false,
    });
    expect(calls).toEqual(["unenroll:v2"]);
  });

  it("F2: keeps a removal that threw before Auth answered a plain failure, with no fresh read", async () => {
    const { client, raw } = fakeClient();
    raw.auth.mfa.unenroll.mockRejectedValueOnce(new Error("network down"));
    await expect(removeFactor("v2", client)).resolves.toEqual({
      ok: false,
      message: OPERATOR_MFA_MESSAGES.generic,
      reread: false,
      mismatch: false,
    });
    expect(raw.auth.refreshSession).not.toHaveBeenCalled();
  });

  it("F3: treats a refusal by the MFA verification hook as its own refusal, never as a wrong code", async () => {
    const { client } = fakeClient({
      verify: { code: "mfa_verification_rejected", status: 403 },
    });

    await expect(verifyCode("v1", "123456", client)).resolves.toEqual({
      ok: false,
      message: OPERATOR_MFA_MESSAGES.rejected,
      reread: false,
      mismatch: false,
    });
  });

  it("confirms the operator session only when the database returns the caller's own login", async () => {
    await expect(confirmOperatorSession(fakeClient().client)).resolves.toBe(
      true,
    );

    for (const rpc of [
      { data: { operator_id: "other" }, error: null },
      { data: null, error: { code: "42501", message: "x" } },
      { data: USER, error: null },
      { data: null, error: null },
    ]) {
      await expect(
        confirmOperatorSession(fakeClient({ rpc }).client),
      ).resolves.toBe(false);
    }
  });

  it("refuses a caller with no signed-in user without asking the database", async () => {
    const { client, calls } = fakeClient({ user: null });
    await expect(confirmOperatorSession(client)).resolves.toBe(false);
    expect(calls).not.toContain("rpc:platform_operator_session");
  });

  it.each<[string, AuthSessionMissingError | AuthApiError]>([
    ["no session", new AuthSessionMissingError()],
    [
      "a token the auth server refuses (401)",
      new AuthApiError("invalid JWT", 401, "bad_jwt"),
    ],
    [
      "a user the auth server does not know (403)",
      new AuthApiError("user not found", 403, "user_not_found"),
    ],
    [
      "a refresh token the auth server no longer has",
      new AuthApiError("not found", 400, "refresh_token_not_found"),
    ],
  ])(
    "refuses, without asking the database, when the user lookup answers %s",
    async (_label, userError) => {
      const { client, calls } = fakeClient({ userError });
      await expect(confirmOperatorSession(client)).resolves.toBe(false);
      expect(calls).not.toContain("rpc:platform_operator_session");
    },
  );

  it.each([
    ["a fetch failure", new AuthRetryableFetchError("fetch failed", 0)],
    [
      "a 503 from the auth server",
      new AuthRetryableFetchError("Service Unavailable", 503),
    ],
    [
      "a 500 API answer",
      new AuthApiError("unexpected failure", 500, "unexpected_failure"),
    ],
    [
      "a timeout (408), which judges no token",
      new AuthApiError("timed out", 408, "request_timeout"),
    ],
    [
      "a rate limit (429), which judges no token",
      new AuthApiError("rate limited", 429, "over_request_rate_limit"),
    ],
    [
      "an unreadable answer",
      new AuthUnknownError("unreadable", new SyntaxError("bad body")),
    ],
    ["an error that is not an Auth error", { status: 401, message: "x" }],
  ])(
    "fails, never refuses, when the user lookup answers %s",
    async (_label, userError) => {
      const { client, calls } = fakeClient({ userError });
      await expect(confirmOperatorSession(client)).rejects.toThrow(
        "The signed-in user could not be read",
      );
      expect(calls).not.toContain("rpc:platform_operator_session");
    },
  );

  it("keeps the auth server's own words out of a failed user lookup", async () => {
    const echoed = "owner@example.test sent Bearer not-a-real-token";

    const { client } = fakeClient({
      userError: new AuthRetryableFetchError(echoed, 502),
    });

    const failure = await confirmOperatorSession(client).catch(
      (error: unknown) => error,
    );

    assert(failure instanceof Error);
    expect(failure.message).not.toContain("owner@example.test");
    expect(failure.message).not.toContain("not-a-real-token");
  });

  it.each([
    ["a connection failure", { code: "08006", message: "connection failure" }],
    [
      "a statement timeout",
      {
        code: "57014",
        message: "canceling statement due to statement timeout",
      },
    ],
    ["an error with no code", { message: "upstream unavailable" }],
  ])(
    "fails, never refuses, when the database answers %s",
    async (_label, error) => {
      const { client } = fakeClient({ rpc: { data: null, error } });
      await expect(confirmOperatorSession(client)).rejects.toThrow(
        error.message,
      );
    },
  );

  it("lets a thrown database call fail the check", async () => {
    const { client, raw } = fakeClient();
    const outage = new Error("fetch failed");
    raw.rpc.mockRejectedValueOnce(outage);
    await expect(confirmOperatorSession(client)).rejects.toBe(outage);
  });

  it("lets a thrown user read fail the check without asking the database", async () => {
    const { client, raw, calls } = fakeClient();
    const outage = new Error("fetch failed");
    raw.auth.getUser.mockRejectedValueOnce(outage);
    await expect(confirmOperatorSession(client)).rejects.toBe(outage);
    expect(calls).not.toContain("rpc:platform_operator_session");
  });

  it("never writes to the console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockReturnValue(undefined),
    );

    const { client } = fakeClient({
      factors: [[factor("v1")]],
      levels: ["aal2"],
    });

    await enrolFactor(client);
    await verifyCode("new-factor", "123456", client);
    await readFactorState(client);

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
