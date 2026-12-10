import { describe, expect, it } from "vitest";

import config, { reasons } from "../../../oxlint.config.mts";

const unstated = (reason: string) =>
  reason.trim() !== reason || reason.length <= 12 || !reason.endsWith(".");

describe("root lint policy reasons", () => {
  it("states one reason for every ignored path", () => {
    const patterns = reasons.ignores.flatMap((ignore) => ignore.patterns);

    expect(patterns).toEqual(config.ignorePatterns);
    expect(new Set(patterns).size).toBe(patterns.length);
    expect(
      reasons.ignores.filter(
        (ignore) => ignore.patterns.length === 0 || unstated(ignore.reason),
      ),
    ).toEqual([]);
  });

  it("states one reason for every adaptation and applies each as written", () => {
    const written = reasons.adaptations.flatMap((group) =>
      Object.entries(group.rules),
    );

    const applied = config.overrides?.find(
      (override) => override.rules?.["func-style"] !== undefined,
    )?.rules;

    expect(new Set(written.map(([name]) => name)).size).toBe(written.length);
    expect(
      reasons.adaptations.filter((group) => unstated(group.reason)),
    ).toEqual([]);
    expect(
      Object.fromEntries(written.map(([name]) => [name, applied?.[name]])),
    ).toEqual(Object.fromEntries(written));
  });

  it("states a reason for every scoped override", () => {
    expect(reasons.overrides.map((entry) => entry.override)).toEqual(
      config.overrides,
    );
    expect(reasons.overrides.filter((entry) => unstated(entry.reason))).toEqual(
      [],
    );
  });
});
