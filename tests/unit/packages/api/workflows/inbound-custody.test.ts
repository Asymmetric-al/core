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
    ).toBe(
      "The message expired 14 days after first receipt. Support can no longer take it in.",
    );
  });

  it.each([
    [
      "waiting",
      "delivery_failed",
      "Support will retry delivery if the message hasn’t expired.",
    ],
    [
      "held",
      "not_delivered",
      "Delivery stopped after five failed attempts. The message expires 14 days after first receipt.",
    ],
    [
      "expired",
      "not_delivered",
      "The message expired 14 days after first receipt. Support can no longer take it in.",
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
