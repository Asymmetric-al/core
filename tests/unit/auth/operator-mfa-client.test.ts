import { afterEach, describe, expect, it, vi } from "vitest";

import { OPERATOR_MFA_MESSAGES } from "../../../packages/auth/operator-mfa";
import {
  readFactorState,
  readPlatformHistory,
  removeFactor,
  startEnrolment,
  verifyCode,
} from "../../../packages/auth/operator-mfa-client";

const GENERIC_FAILURE = {
  ok: false,
  message: OPERATOR_MFA_MESSAGES.generic,
  reread: false,
  mismatch: false,
};

const SERVER_FAILURE = {
  ok: false,
  message: OPERATOR_MFA_MESSAGES.mismatch,
  reread: false,
  mismatch: true,
};

const HISTORY_ROW = {
  id: "00000000-0000-4000-8000-0000000000e1",
  createdAt: "2026-11-27T10:00:00+00:00",
  action: "kill_switch.global.set",
  result: "succeeded",
  identityMode: "admin",
  actorId: "operator:wren",
  policyId: "eve.governance",
  changeSummary: "Switched the assistant off everywhere",
  decisionSummary: "Allowed for a confirmed operator",
};

function answerWith(body: string, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response(body, { status })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("operator MFA browser client", () => {
  it("passes every factor state the server sends through unchanged", async () => {
    for (const state of [
      { kind: "enrol" },
      { kind: "refused" },
      { kind: "challenge", factorIds: ["factor-1", "factor-2"] },
      {
        kind: "area",
        factors: [
          {
            id: "factor-1",
            friendlyName: "Authenticator 2026-11-27 10:00:00 UTC",
            createdAt: "2026-11-27T10:00:00Z",
          },
        ],
      },
      { kind: "failed", message: OPERATOR_MFA_MESSAGES.network },
    ]) {
      answerWith(JSON.stringify(state));

      await expect(readFactorState()).resolves.toStrictEqual(state);
    }
  });

  it("reads a refusal body, a non-object body or an unreadable body as a failed factor state", async () => {
    for (const body of [
      JSON.stringify({ error: "Unauthorized" }),
      JSON.stringify(null),
      JSON.stringify([]),
      JSON.stringify({ kind: 7 }),
      "not json",
    ]) {
      answerWith(body, 401);

      await expect(readFactorState()).resolves.toStrictEqual({
        kind: "failed",
        message: OPERATOR_MFA_MESSAGES.generic,
      });
    }
  });

  it("returns the server's enrolment, success and failure answers unchanged", async () => {
    const enrolment = {
      ok: true,
      factorId: "factor-1",
      qrCode: "data:image/svg+xml;base64,AAAA",
      secret: "JBSWY3DPEHPK3PXP",
    };

    answerWith(JSON.stringify(enrolment));
    await expect(startEnrolment()).resolves.toStrictEqual(enrolment);

    answerWith(JSON.stringify({ ok: true }));
    await expect(verifyCode("factor-1", "123456")).resolves.toStrictEqual({
      ok: true,
    });

    answerWith(JSON.stringify({ ok: true }));
    await expect(removeFactor("factor-1")).resolves.toStrictEqual({ ok: true });

    for (const run of [
      startEnrolment,
      () => verifyCode("factor-1", "000000"),
      () => removeFactor("factor-1"),
    ]) {
      answerWith(JSON.stringify(SERVER_FAILURE), 400);

      await expect(run()).resolves.toStrictEqual(SERVER_FAILURE);
    }
  });

  it("turns a refusal body or an unreadable body into the generic failure", async () => {
    for (const body of [
      JSON.stringify({ error: "Not found" }),
      JSON.stringify({ ok: "true" }),
      JSON.stringify({ ok: false }),
      "",
    ]) {
      answerWith(body, 404);

      await expect(verifyCode("factor-1", "123456")).resolves.toStrictEqual(
        GENERIC_FAILURE,
      );
    }
  });

  it("reads a body that leaves out part of its kind's fields as a failure", async () => {
    for (const state of [
      { kind: "unknown" },
      { kind: "challenge" },
      { kind: "challenge", factorIds: ["factor-1", 2] },
      { kind: "area", factors: [{ id: "factor-1" }] },
      { kind: "failed" },
    ]) {
      answerWith(JSON.stringify(state));

      await expect(readFactorState()).resolves.toStrictEqual({
        kind: "failed",
        message: OPERATOR_MFA_MESSAGES.generic,
      });
    }

    for (const enrolment of [
      { ok: true },
      { ok: true, factorId: "factor-1", qrCode: "data:," },
      { ok: true, factorId: 1, qrCode: "data:,", secret: "JBSWY3DPEHPK3PXP" },
    ]) {
      answerWith(JSON.stringify(enrolment));

      await expect(startEnrolment()).resolves.toStrictEqual(GENERIC_FAILURE);
    }

    for (const refusal of [
      { ok: false, message: "Server text" },
      { ok: false, message: "Server text", reread: "no", mismatch: false },
    ]) {
      answerWith(JSON.stringify(refusal), 400);

      await expect(removeFactor("factor-1")).resolves.toStrictEqual(
        GENERIC_FAILURE,
      );
    }

    for (const history of [
      { kind: "rows" },
      { kind: "rows", rows: [{}] },
      { kind: "rows", rows: [{ ...HISTORY_ROW, actorId: null }] },
    ]) {
      answerWith(JSON.stringify(history));

      await expect(readPlatformHistory()).resolves.toStrictEqual({
        kind: "failed",
      });
    }
  });

  it("returns a success body with extra fields as the server sent it", async () => {
    answerWith(JSON.stringify({ ok: true, extra: 1 }));

    await expect(verifyCode("factor-1", "123456")).resolves.toStrictEqual({
      ok: true,
      extra: 1,
    });
  });

  it("reads platform history rows, a refusal and a failure, and anything else as a failure", async () => {
    for (const history of [
      { kind: "rows", rows: [HISTORY_ROW] },
      { kind: "rows", rows: [] },
      { kind: "refused" },
      { kind: "failed" },
    ]) {
      answerWith(JSON.stringify(history));

      await expect(readPlatformHistory()).resolves.toStrictEqual(history);
    }

    for (const body of [
      JSON.stringify({ kind: "other" }),
      JSON.stringify({ error: "Unavailable" }),
      "not json",
    ]) {
      answerWith(body, 503);

      await expect(readPlatformHistory()).resolves.toStrictEqual({
        kind: "failed",
      });
    }
  });
});
