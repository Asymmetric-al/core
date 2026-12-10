import { describe, expect, it } from "vitest";

import config, { reasons } from "../../../oxlint.config.mts";

const stated = (reason: string) =>
  reason.trim() === reason && reason.length > 12 && reason.endsWith(".");

describe("root lint policy reasons", () => {
  it("states one reason for every ignored path", () => {
    const patterns = reasons.ignores.flatMap((ignore) => ignore.patterns);
    expect(patterns).toEqual(config.ignorePatterns);
    expect(new Set(patterns).size).toBe(patterns.length);
    for (const ignore of reasons.ignores) {
      expect(ignore.patterns.length, ignore.reason).toBeGreaterThan(0);
      expect(stated(ignore.reason), ignore.reason).toBe(true);
    }
  });

  it("states one reason for every adaptation and applies each as written", () => {
    const names = reasons.adaptations.flatMap((group) =>
      Object.keys(group.rules),
    );
    expect(new Set(names).size).toBe(names.length);
    const applied = config.overrides?.find(
      (override) => override.rules?.["func-style"] !== undefined,
    )?.rules;
    for (const group of reasons.adaptations) {
      expect(stated(group.reason), group.reason).toBe(true);
      for (const [name, value] of Object.entries(group.rules))
        expect(applied?.[name], name).toEqual(value);
    }
  });

  it("states a reason for every scoped override", () => {
    expect(reasons.overrides.map((entry) => entry.override)).toEqual(
      config.overrides,
    );
    for (const entry of reasons.overrides)
      expect(stated(entry.reason), JSON.stringify(entry.override.files)).toBe(
        true,
      );
  });
});
