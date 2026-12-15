import {
  providerDidNotAnswer,
  rejectedUserRead,
  SessionUnavailableError,
} from "@asym/auth/provider-answer";
import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

describe("rejectedUserRead: a user read that rejected instead of answering", () => {
  it("keeps an object the provider rejected with as the error", () => {
    const cause = new TypeError("fetch failed");

    const answer = rejectedUserRead(cause);

    expect(answer).toEqual({
      data: { user: null },
      error: cause,
      rejected: true,
    });
    expect(answer.error).toBe(cause);
    expect(providerDidNotAnswer(answer.error)).toBe(true);
  });

  it.each([undefined, null, 0, "", false])(
    "answers an empty rejection (%j) with a session outage that carries no cause",
    (cause) => {
      const { error, rejected } = rejectedUserRead(cause);

      expect(rejected).toBe(true);
      expect(error).toBeInstanceOf(SessionUnavailableError);
      expect("cause" in error).toBe(false);
      expect(providerDidNotAnswer(error)).toBe(true);
    },
  );

  it.each(["socket hang up", 503, true])(
    "answers a bare value (%j) with a session outage that keeps it as the cause, read as the provider not answering",
    (cause) => {
      const { error } = rejectedUserRead(cause);

      expect(error).toBeInstanceOf(SessionUnavailableError);
      expect(error).toMatchObject({ status: 503, cause });
      expect(providerDidNotAnswer(cause)).toBe(true);
      expect(providerDidNotAnswer(error)).toBe(true);
    },
  );
});

describe("providerDidNotAnswer: which errors mean the provider did not answer", () => {
  it.each([
    ["no error", null, false],
    ["a missing session", new AuthSessionMissingError(), false],
    ["a refused token", new AuthApiError("invalid JWT", 401, "bad_jwt"), false],
    [
      "an expired refresh token",
      new AuthApiError("expired", 400, "session_expired"),
      false,
    ],
    ["a provider error", new AuthApiError("down", 500, "unexpected"), true],
    ["a session outage", new SessionUnavailableError(), true],
  ] as const)("reads %s as %j", (_what, error, unanswered) => {
    expect(providerDidNotAnswer(error)).toBe(unanswered);
  });
});
