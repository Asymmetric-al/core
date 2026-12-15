import { describe, expect, it, vi } from "vitest";

import {
  hasNonZeroNumber,
  isBoolean,
  isFiniteNumber,
  isNumber,
  isObjectValue,
  isString,
  readFormText,
  runDetached,
} from "../../../../../apps/admin/app/(app)/_lib/route-guards";
import {
  automationFailureAttribution,
  automationRecentRuns,
  automationRuleTitle,
} from "../../../../../apps/admin/app/(app)/automations/automation-rules";

describe("app route guards", () => {
  it("preserves exact truthiness semantics for nullable numbers including negative adjustments", () => {
    expect(hasNonZeroNumber(1050)).toBe(true);
    expect(hasNonZeroNumber(-250)).toBe(true);
    expect(hasNonZeroNumber(0)).toBe(false);
    expect(hasNonZeroNumber(-0)).toBe(false);
    expect(hasNonZeroNumber(Number.NaN)).toBe(false);
    expect(hasNonZeroNumber(null)).toBe(false);
    expect(hasNonZeroNumber(undefined)).toBe(false);
  });

  it("narrows primitives and objects without accepting arrays or null", () => {
    expect(isString("abc")).toBe(true);
    expect(isString(1)).toBe(false);
    expect(isNumber(42)).toBe(true);
    expect(isNumber(Number.NaN)).toBe(true);
    expect(isFiniteNumber(42)).toBe(true);
    expect(isFiniteNumber(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isBoolean(false)).toBe(true);
    expect(isBoolean("false")).toBe(false);
    expect(isObjectValue({ ok: true })).toBe(true);
    expect(isObjectValue(null)).toBe(false);
    expect(isObjectValue([])).toBe(false);
  });

  it("reads only string FormData values and avoids stringifying File entries", () => {
    const formData = new FormData();
    formData.set("subject", "Need receipt");
    formData.set("attachment", new File(["hello"], "receipt.txt"));

    expect(readFormText(formData, "subject")).toBe("Need receipt");
    expect(readFormText(formData, "attachment")).toBe("");
    expect(readFormText(formData, "missing")).toBe("");
  });

  it("rethrows rejected detached tasks on a microtask instead of swallowing failures", async () => {
    const queued: (() => void)[] = [];

    const spy = vi
      .spyOn(globalThis, "queueMicrotask")
      .mockImplementation((task) => {
        queued.push(task);
      });

    try {
      const boom = new Error("detached failure");
      runDetached(Promise.reject(boom));
      await Promise.resolve();
      await Promise.resolve();

      expect(queued).toHaveLength(1);
      expect(() => queued[0]?.()).toThrow("detached failure");
    } finally {
      spy.mockRestore();
    }
  });

  it("tolerates synchronous or undefined mock return values in runDetached", () => {
    expect(() => runDetached(undefined)).not.toThrow();
    expect(() => runDetached("done")).not.toThrow();
  });
});

describe("automation-rules preservation", () => {
  it("formats dotted keys with acronyms and ignores Object.prototype property names", () => {
    expect(automationRuleTitle("giving.pdf-receipt-url")).toBe(
      "Giving: PDF receipt URL",
    );
    expect(automationRuleTitle("giving.constructor-check")).toBe(
      "Giving: constructor check",
    );
    expect(automationRuleTitle("Custom Staff Rule")).toBe("Custom Staff Rule");
  });

  it("reports missing activity distinctly from zero runs and attributes failures accurately", () => {
    expect(automationRecentRuns({})).toEqual({
      summary: "Not reported",
      lastFailure: null,
      failing: false,
    });

    expect(automationRecentRuns({ runs24h: 0, failedRuns24h: 0 })).toEqual({
      summary: "No runs",
      lastFailure: null,
      failing: false,
    });

    const attribution = automationFailureAttribution(
      [
        {
          id: "rule-1",
          name: "giving.thank-you",
          mode: "advanced",
          trigger: { kind: "gift_received" },
          conditions: [],
          actions: [{ kind: "send_email" }],
          runMode: "automatic",
          enabled: true,
          activationStatus: "active",
          runs24h: 5,
          failedRuns24h: 2,
        },
      ],
      { failedRuns24h: 5, failedRunsWithoutRule24h: 1 },
    );

    expect(attribution.failingRules).toHaveLength(1);
    expect(attribution.note).toContain("1 isn't tied to a rule");
    expect(attribution.note).toContain(
      "2 aren't matched to a rule listed here",
    );
  });
});
