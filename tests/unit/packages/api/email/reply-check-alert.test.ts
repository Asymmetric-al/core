import type { captureMessage } from "@asym/lib/monitoring/sentry";
import { describe, expect, it, vi } from "vitest";

import {
  replyCheckSignals,
  reportReplyCheck,
} from "../../../../../packages/api/src/email/reply-check-alert";

const ORGANIZATION = "0a000000-0000-4000-8000-000000000001";

describe("what an operator hears of reply checks", () => {
  it.each(replyCheckSignals)("names %s and the organization only", (signal) => {
    const capture = vi.fn<typeof captureMessage>();
    reportReplyCheck(ORGANIZATION, signal, capture);

    expect(capture).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^Reply check: [a-z ]+$/),
      "warning",
      { organizationId: ORGANIZATION },
    );
  });

  it("never stops the person when the alert cannot be sent", () => {
    const said = vi.spyOn(console, "error").mockReturnValue();

    expect(() => {
      reportReplyCheck(ORGANIZATION, "held_back", () => {
        throw new Error("no line");
      });
    }).not.toThrow();
    expect(said).toHaveBeenCalledExactlyOnceWith(
      "[reply-check] operator_alert_unavailable",
    );
    said.mockRestore();
  });
});
