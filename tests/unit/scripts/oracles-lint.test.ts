import { readFileSync } from "node:fs";
import path from "node:path";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { oracleWorkspaces } from "../../../scripts/oracles/lib/oracle-source.mjs";
import { validateSuppressions } from "../../../tooling/eslint-config/lint.mjs";

const root = process.cwd();

const residualConfig = path.join(
  root,
  "tooling/quality/eslint-residual.config.mjs",
);

const RAW_CAMPAIGN = [
  'import fc from "fast-check";',
  'import { test } from "vitest";',
  "",
  'test("a raw campaign", () => {',
  "  fc.assert(fc.property(fc.integer(), (value) => value === value));",
  "});",
  "",
].join("\n");

const SILENCED_CAMPAIGN = [
  "/* eslint-disable oracle/oracle-property-only, oracle/no-unit-test */",
  RAW_CAMPAIGN,
].join("\n");

const NAMED_ORACLE_ELSEWHERE = [
  "tests/unit/acceptance/issue-2206/oracle.ts",
  "tests/unit/acceptance/issue-2206/oracle-self-check.acceptance.test.ts",
  "tests/unit/scripts/archon-flow-oracle.test.ts",
  "packages/api/src/oracle-cache.ts",
];

function linter(cwd: string) {
  return new ESLint({
    cwd,
    overrideConfigFile: residualConfig,
    allowInlineConfig: false,
  });
}

async function oracleRules(file: string, source: string, cwd = root) {
  const [result] = await linter(cwd).lintText(source, {
    filePath: path.join(root, file),
  });

  return [
    ...new Set(
      (result?.messages ?? [])
        .filter((message) => !message.message.startsWith("Definition for rule"))
        .map((message) => message.ruleId ?? "")
        .filter((rule) => rule.startsWith("oracle/")),
    ),
  ].sort();
}

describe("the oracle lint preset", () => {
  it("rejects a raw campaign in an oracle file", async () => {
    await expect(
      oracleRules("packages/api/tests/oracles/planted.oracle.ts", RAW_CAMPAIGN),
    ).resolves.toEqual(["oracle/no-unit-test", "oracle/oracle-property-only"]);
  });

  it("rejects it when lint runs from the workspace cwd", async () => {
    await expect(
      oracleRules(
        "packages/auth/tests/oracles/planted.oracle.ts",
        RAW_CAMPAIGN,
        path.join(root, "packages/auth"),
      ),
    ).resolves.toEqual(["oracle/no-unit-test", "oracle/oracle-property-only"]);
  });

  it("gives an inline directive no effect in an oracle file", async () => {
    const rules = await oracleRules(
      "packages/api/tests/oracles/planted.oracle.ts",
      SILENCED_CAMPAIGN,
    );

    expect(rules).toContain("oracle/oracle-property-only");
    expect(rules).toContain("oracle/no-unit-test");
    expect(rules).toContain("oracle/no-oracle-disable");
  });

  it.each(NAMED_ORACLE_ELSEWHERE)(
    "leaves %s, which is not an oracle file, to the ordinary rules",
    async (file) => {
      await expect(oracleRules(file, RAW_CAMPAIGN)).resolves.toEqual([]);
    },
  );

  it("finds no oracle-rule violation in any committed oracle file", async () => {
    const files = oracleWorkspaces(root).flatMap(
      (workspace: { dir: string; oracleFiles: string[] }) =>
        workspace.oracleFiles.map((file) => path.join(workspace.dir, file)),
    );

    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      await expect(
        oracleRules(file, readFileSync(path.join(root, file), "utf-8")),
        file,
      ).resolves.toEqual([]);
    }
  });

  it("does not lint the gap check's working copies", async () => {
    await expect(
      linter(root).isPathIgnored(
        path.join(root, "packages/api/.oracle-gaps-4242/src/money/index.ts"),
      ),
    ).resolves.toBe(true);
  });
});

describe("the bulk-suppression file", () => {
  it("cannot hold an oracle rule", () => {
    expect(() =>
      validateSuppressions({
        "packages/ui/tests/oracles/planted.oracle.ts": {
          "oracle/no-unit-test": { count: 1 },
        },
      }),
    ).toThrow(/Invalid or unrelated suppression/);
  });

  it("holds none today", () => {
    const suppressions = z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .parse(
        JSON.parse(
          readFileSync(
            path.join(root, "tooling/eslint-config/suppressions.json"),
            "utf-8",
          ),
        ),
      );

    const oracleEntries = Object.values(suppressions).flatMap((rules) =>
      Object.keys(rules).filter((rule) => rule.startsWith("oracle/")),
    );

    expect(oracleEntries).toEqual([]);
  });
});
