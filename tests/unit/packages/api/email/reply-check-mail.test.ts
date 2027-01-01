import { describe, expect, it } from "vitest";

import { mailOf } from "../../../../../packages/api/src/email/reply-check-parts";

describe("what a person hears of the mail of a reply check", () => {
  it.each([
    [
      "rate_limited",
      "Too many emails were leaving at once. Try again in a minute.",
    ],
    [
      "daily_quota_exceeded",
      "Your organization reached its email limit for today. Try again tomorrow.",
    ],
    [
      "monthly_quota_exceeded",
      "Your organization reached its email limit for this month. Raise the limit at your email service, or try again next month.",
    ],
  ])(
    "says which limit ended it with %s, and when to try again",
    (code, reason) => {
      expect(
        mailOf({ mail_status: "failed", mail_problem: code }),
      ).toStrictEqual({ mail: "not_sent", reason });
    },
  );
});
