import { tmpdir } from "node:os";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const targets = [
  "apps/admin",
  "apps/donor",
  "apps/missionary",
  "packages/auth",
  "packages/database",
  "packages/lib",
  "packages/missionary",
  "packages/ui",
];

const invalid = `import { useState, useEffect } from "react";
export function useConditional(enabled: boolean) { if (enabled) useState(0); }
export function useEarlyReturn(enabled: boolean) { if (!enabled) return; useEffect(() => {}, []); }
export function useRepeated() { for (let index = 0; index < 2; index++) useState(0); }
`;

const valid = `import { useState, useEffect } from "react";
export function useValid(enabled: boolean) { const [value] = useState(0); useEffect(() => { if (enabled) void value; }, [enabled, value]); return value; }
`;

describe("native Rules of Hooks coverage for non-JSX modules", () => {
  let directory: string;
  let findings: ReturnType<typeof lintSamples>;

  beforeAll(() => {
    directory = policyFixture();
    const samples = new Map<string, string>();

    for (const target of targets) {
      samples.set(`${target}/native-hook-invalid.ts`, invalid);
      samples.set(`${target}/native-hook-valid.ts`, valid);
    }

    findings = lintSamples(directory, samples, 1);
  }, timeout);

  afterAll(() => removeFixture(tmpdir(), directory));

  it.each(targets)("enforces react-hooks/rules-of-hooks in %s", (target) => {
    const bad = findings.filter(
      (row) =>
        row.filename === `${target}/native-hook-invalid.ts` &&
        row.code === "react-hooks(rules-of-hooks)",
    );

    expect(bad).toHaveLength(3);

    const good = findings.filter(
      (row) =>
        row.filename === `${target}/native-hook-valid.ts` &&
        row.code === "react-hooks(rules-of-hooks)",
    );

    expect(good).toEqual([]);
  });
});
