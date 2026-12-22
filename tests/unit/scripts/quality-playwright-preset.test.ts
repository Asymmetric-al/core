import plugin from "eslint-plugin-playwright";
import { scopePlaywright } from "ultracite/oxlint/playwright/js-plugins";
import { expect, test } from "vitest";

import config, { policyRules, reasons } from "../../../oxlint.config.mts";

const preset = scopePlaywright({ files: ["probe.spec.ts"] });

const enabled = Object.entries(preset.overrides[0]?.rules ?? {})
  .filter(([, value]) => value !== "off")
  .map(([name]) => name);

const recordedOff = reasons.adaptations.flatMap((group) =>
  Object.entries(group.rules)
    .filter(
      ([name, value]) => name.startsWith("playwright/") && value === "off",
    )
    .map(([name]) => name),
);

const scoped = (config.overrides ?? []).filter((override) =>
  Object.keys(override.rules ?? {}).some(
    (name) =>
      name.startsWith("playwright/") && override.rules?.[name] !== "off",
  ),
);

test("enforces every Playwright rule Ultracite enables unless a reason records it off", () => {
  expect(enabled.length).toBeGreaterThan(50);
  expect(
    enabled.filter(
      (name) => !policyRules.has(name) && !recordedOff.includes(name),
    ),
  ).toEqual([]);
  expect(recordedOff.filter((name) => !enabled.includes(name))).toEqual([]);
});

test("keeps every rule of the plugin's recommended set on browser specs", () => {
  const recommended = Object.entries(
    plugin.configs["flat/recommended"].rules ?? {},
  )
    .filter(
      ([name, value]) => name.startsWith("playwright/") && value !== "off",
    )
    .map(([name]) => name);

  expect(recommended.length).toBeGreaterThan(20);
  expect(recommended.filter((name) => !policyRules.has(name))).toEqual([]);
});

test("applies the Playwright rules to browser specs only", () => {
  expect(scoped).toHaveLength(1);
  expect(scoped[0]?.files).toEqual([
    expect.stringMatching(/^tests\/e2e\//u),
    expect.stringMatching(/^tests\/perf\//u),
    expect.stringMatching(/^tests\/fixtures\/base-ui-compliance\/specs\//u),
    expect.stringMatching(/^apps\/factory-console\/tests\/e2e\//u),
  ]);
});
