import { describe, expect, it } from "vitest";

import {
  countWorkflowNotifications,
  evaluateWorkflowNotification,
} from "../../../../../packages/api/src/workflows/notification-policy";

describe("workflow notification policy (#298)", () => {
  it("treats dead-letter work as urgent everywhere (stuck infrastructure)", () => {
    const decision = evaluateWorkflowNotification({
      productArea: "email",
      state: "dead_letter",
    });

    expect(decision.level).toBe("urgent");
  });

  it("keeps review-held email visible, not urgent: staff can't route it", () => {
    // No staff screen routes a held email; only an administrator can, so
    // counting it as urgent staff work would ask staff for the impossible.
    const decision = evaluateWorkflowNotification({
      productArea: "email",
      state: "action_required",
    });

    expect(decision.level).toBe("visible");
    expect(decision.reason).toMatch(/administrator/i);
    expect(decision.reason).not.toMatch(/staff action/i);
  });

  it("leaves review-held email out of the urgent count", () => {
    const counts = countWorkflowNotifications(
      (
        [
          { productArea: "email", state: "action_required" },
          { productArea: "email", state: "dead_letter" },
        ] as const
      ).map((input) => evaluateWorkflowNotification(input)),
    );

    expect(counts).toEqual({ urgent: 1, visible: 1 });
  });

  it("treats failed money workflows as urgent (donor trust, money integrity)", () => {
    expect(
      evaluateWorkflowNotification({
        productArea: "donations",
        state: "failed",
      }).level,
    ).toBe("urgent");
    expect(
      evaluateWorkflowNotification({
        productArea: "giving",
        state: "failed",
      }).level,
    ).toBe("urgent");
  });

  it("keeps routine retryable failures visible, not urgent", () => {
    const decision = evaluateWorkflowNotification({
      productArea: "donations",
      state: "retrying",
    });

    expect(decision.level).toBe("visible");
  });

  it("lets tenant overrides adjust behavior without making defaults noisy", () => {
    const escalated = evaluateWorkflowNotification(
      { productArea: "email", state: "retrying" },
      { urgentOnRetry: ["email"] },
    );

    expect(escalated.level).toBe("urgent");

    const muted = evaluateWorkflowNotification(
      { productArea: "donations", state: "failed" },
      { muteFailed: ["donations"] },
    );

    expect(muted.level).toBe("visible");

    // Untouched areas keep the quiet defaults.
    const untouched = evaluateWorkflowNotification(
      { productArea: "email", state: "retrying" },
      { muteFailed: ["donations"] },
    );

    expect(untouched.level).toBe("visible");
  });

  it("counts urgent and visible items for the Mission Control header", () => {
    const counts = countWorkflowNotifications(
      (
        [
          { productArea: "donations", state: "failed" },
          { productArea: "email", state: "retrying" },
          { productArea: "email", state: "completed" },
        ] as const
      ).map((input) => evaluateWorkflowNotification(input)),
    );

    expect(counts).toEqual({ urgent: 1, visible: 2 });
  });
});
