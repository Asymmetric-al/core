import path from "node:path";

import plugin from "eslint-plugin-playwright";
import type { DummyRuleMap } from "oxlint";
import { scopePlaywright } from "ultracite/oxlint/playwright/js-plugins";
import { expect, test } from "vitest";

import config, { reasons } from "../../../oxlint.config.mts";

const browserSpecs = [
  "tests/e2e/probe.spec.ts",
  "tests/perf/probe.spec.ts",
  "tests/fixtures/base-ui-compliance/specs/probe.spec.ts",
  "apps/factory-console/tests/e2e/probe.spec.ts",
];

const enabledIn = (rules: DummyRuleMap = {}) =>
  Object.entries(rules)
    .filter(
      ([name, value]) =>
        name.startsWith("playwright/") &&
        (Array.isArray(value) ? value[0] : value) !== "off",
    )
    .map(([name]) => name);

const enforcedOn = (file: string) => {
  const matches = (globs: string[] = []) =>
    globs.some((glob) => path.posix.matchesGlob(file, glob));

  return enabledIn(
    Object.fromEntries(
      config.overrides
        .filter(
          ({ files, excludeFiles }) => matches(files) && !matches(excludeFiles),
        )
        .flatMap(({ rules }) => Object.entries(rules ?? {})),
    ),
  );
};

const preset = enabledIn(
  scopePlaywright({ files: browserSpecs }).overrides[0]?.rules,
);

const recordedOff = reasons.adaptations
  .flatMap((group) => Object.keys(group.rules))
  .filter((name) => name.startsWith("playwright/"));

test.each(browserSpecs)(
  "enforces Ultracite's Playwright preset on %s, less the rules recorded off",
  (file) => {
    expect(preset.length).toBeGreaterThan(50);
    expect([...enforcedOn(file), ...recordedOff].toSorted()).toEqual(
      preset.toSorted(),
    );
  },
);

test("records off no rule of the plugin's own recommended set", () => {
  const recommended = enabledIn(plugin.configs["flat/recommended"].rules);

  expect(recommended.length).toBeGreaterThan(20);
  expect(recommended.filter((name) => recordedOff.includes(name))).toEqual([]);
});

test.each(["tests/unit/probe.test.ts", "apps/admin/lib/probe.ts"])(
  "leaves %s to the rules of its own runner",
  (file) => {
    expect(enforcedOn(file)).toEqual([]);
  },
);
