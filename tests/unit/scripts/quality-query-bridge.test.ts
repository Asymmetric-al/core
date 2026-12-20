import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  invoke,
  launcherFiles,
  policyFiles,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const fixtures = path.join(root, "tests/fixtures/quality/query");

const oxlintRules = [
  "exhaustive-deps",
  "no-unstable-deps",
  "stable-query-client",
  "infinite-query-property-order",
  "mutation-property-order",
];

const bridgeCases = [
  { file: "imported-void.ts", rule: "no-void-query-fn" },
  { file: "inline-void.ts", rule: "no-void-query-fn" },
  { file: "union-undefined.ts", rule: "no-void-query-fn" },
  { file: "wrapped-void.ts", rule: "no-void-query-fn" },
  { file: "direct-rest.tsx", rule: "no-rest-destructuring" },
  { file: "wrapped-rest.tsx", rule: "no-rest-destructuring" },
];

let directory: string;

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), "quality-query-"));
  symlinkSync(
    path.join(root, "node_modules"),
    path.join(directory, "node_modules"),
    "junction",
  );

  // Exercise the public launcher with the full policy, including rules that still have pending repairs.
  for (const file of [...policyFiles, ...launcherFiles]) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(directory, file));
  }
});

afterAll(() => removeFixture(tmpdir(), directory));

describe.each(["fail", "clean"])("%s Query controls", (tree) => {
  it(
    "exercises the five JS plugin rules through the launcher",
    { timeout },
    () => {
      const scope = `oxlint-${tree}`;
      mkdirSync(path.join(directory, scope));

      for (const rule of oxlintRules) {
        copyFileSync(
          path.join(fixtures, tree, `${rule}.ts.txt`),
          path.join(directory, scope, `${rule}.ts`),
        );
      }

      const result = invoke(
        ["--format", "json", scope],
        directory,
        path.join(directory, "tooling/quality/lint.mts"),
      );

      expect(result.status, result.output).toBe(tree === "fail" ? 1 : 0);

      const report = z
        .looseObject({
          number_of_files: z.number(),
          diagnostics: z.array(
            z.looseObject({
              filename: z.string(),
              code: z.string(),
              severity: z.string(),
            }),
          ),
        })
        .parse(JSON.parse(result.stdout));

      const rules = tree === "fail" ? oxlintRules : [];
      expect(report.number_of_files).toBe(oxlintRules.length);
      expect(report.diagnostics, result.stdout).toHaveLength(rules.length);

      for (const rule of rules) {
        const diagnostic = report.diagnostics.find(
          (item) => item.code === `query(${rule})`,
        );

        expect(diagnostic?.severity).toBe("error");
        expect(diagnostic?.filename).toMatch(
          new RegExp(`[/\\\\]${rule}\\.ts$`),
        );
      }
    },
  );

  it(
    "exercises the two typed rules from a Query workspace",
    { timeout },
    () => {
      const workspace = path.join(directory, "packages", tree);
      mkdirSync(workspace, { recursive: true });
      symlinkSync(
        path.join(root, "packages/database/node_modules"),
        path.join(workspace, "node_modules"),
        "junction",
      );
      writeFileSync(
        path.join(workspace, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            module: "esnext",
            moduleResolution: "bundler",
            target: "es2022",
            strict: true,
          },
          include: ["*.ts", "*.tsx"],
        }),
      );
      copyFileSync(
        path.join(fixtures, "loaders.ts.txt"),
        path.join(workspace, "loaders.ts"),
      );

      for (const { file } of bridgeCases) {
        copyFileSync(
          path.join(fixtures, tree, `${file}.txt`),
          path.join(workspace, file),
        );
      }

      const result = invoke(
        [
          "--config",
          path.join(root, "tooling/quality/eslint-query.config.mjs"),
          "--no-inline-config",
          "--exit-on-fatal-error",
          "--max-warnings",
          "0",
          "--format",
          "json",
          "**/*.{ts,tsx}",
        ],
        workspace,
        path.join(root, "node_modules/eslint/bin/eslint.js"),
      );

      expect(result.status, result.output).toBe(tree === "fail" ? 1 : 0);

      const report = z
        .array(
          z.looseObject({
            filePath: z.string(),
            messages: z.array(
              z.looseObject({ ruleId: z.string(), severity: z.number() }),
            ),
          }),
        )
        .parse(JSON.parse(result.stdout));

      expect(report).toHaveLength(bridgeCases.length + 1);

      for (const { file, rule } of bridgeCases) {
        const entry = report.find(
          (item) => item.filePath === path.join(workspace, file),
        );

        const expected =
          tree === "fail"
            ? [{ ruleId: `@tanstack/query/${rule}`, severity: 2 }]
            : [];

        expect(entry?.messages).toHaveLength(expected.length);
        expect(entry?.messages).toMatchObject(expected);
      }

      expect(
        report.find(
          (item) => item.filePath === path.join(workspace, "loaders.ts"),
        )?.messages,
      ).toEqual([]);
    },
  );
});
