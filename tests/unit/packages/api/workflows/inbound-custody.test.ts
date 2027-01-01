import { describe, expect, it } from "vitest";

import { settledRoute } from "../../../../../packages/api/src/workflows/adapters/inbound-custody";

describe("the result of mail that Support settled", () => {
  it("names no way in, because mail of a conversation arrives without its address", () => {
    expect(
      settledRoute({
        outcome: "routed",
        conversationId: "4b0f5b0e-3f0e-4f43-9d47-4a3c5f0d7a10",
        messageId: "4b0f5b0e-3f0e-4f43-9d47-4a3c5f0d7a11",
      }),
    ).toMatchObject({
      status: "routed",
      reason: "Support delivered this message to its inbox.",
    });
  });

  it("blames nobody when the text was deleted after 14 days", () => {
    expect(
      settledRoute({
        outcome: "kept",
        state: "expired",
        reason: "organization_paused",
      }).reason,
    ).toBe("Support kept this message for 14 days and then deleted its text.");
  });

  it.each([
    [
      "waiting",
      "delivery_failed",
      "Support couldn’t deliver this message and tries again within an hour.",
    ],
    [
      "held",
      "not_delivered",
      "Support tried five times to deliver this message and stopped. Its text is deleted after 14 days.",
    ],
    [
      "expired",
      "not_delivered",
      "Support kept this message for 14 days and then deleted its text.",
    ],
  ] as const)(
    "says what a failed delivery means for mail that is %s (%s)",
    (state, reason, words) => {
      expect(
        settledRoute({ outcome: "kept", state, reason, problem: "54000" }),
      ).toMatchObject({ status: "kept", reason: words, problem: "54000" });
    },
  );
});
