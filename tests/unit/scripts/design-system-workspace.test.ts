import { tmpdir } from "node:os";
import path from "node:path";

import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lintInvocation } from "../../../tooling/eslint-config/lint.mjs";
import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const root = process.cwd();

const workspaces = [
  "apps/admin",
  "apps/donor",
  "apps/missionary",
  "apps/factory-console",
  "packages/ui",
  "packages/missionary",
];

const appRouterRoot = (workspace: string) =>
  workspace === "apps/factory-console" ? "src/app" : "app";

describe("workspace configuration under the standalone UI bridge and Oxlint", () => {
  for (const workspace of workspaces) {
    it(`preserves the TypeScript parser and all six shadcn rules for ${workspace}`, async () => {
      const workspaceRoot = path.join(root, workspace);

      const invocation = lintInvocation({
        rootDir: root,
        cwd: workspaceRoot,
        args: ["."],
      });

      expect(invocation.configFile).toBe(
        path.join(root, "tooling/quality/eslint-ui.config.mjs"),
      );

      const eslint = new ESLint({
        cwd: invocation.cwd,
        overrideConfigFile: invocation.configFile,
      });

      const effective = await eslint.calculateConfigForFile(
        path.join(workspaceRoot, "components/new-consumer.tsx"),
      );

      expect(effective.languageOptions.parser.meta.name).toContain(
        "typescript-eslint",
      );

      for (const name of [
        "no-restyle",
        "no-raw-colors",
        "no-arbitrary-values",
        "no-inline-styles",
        "no-unknown-classes",
        "require-static-classes",
      ]) {
        expect(effective.rules[`shadcn/${name}`][0]).toBe(2);
      }
    });
  }

  describe("App Router link policy through Oxlint", () => {
    let directory: string;
    let findings: ReturnType<typeof lintSamples>;

    beforeAll(() => {
      directory = policyFixture();
      const samples = new Map<string, string>();

      for (const workspace of workspaces.filter((scope) =>
        scope.startsWith("apps/"),
      )) {
        const base = `${workspace}/${appRouterRoot(workspace)}`;
        samples.set(
          `${base}/page.tsx`,
          "export default function Page() {\n  return null;\n}\n",
        );
        samples.set(
          `${base}/native-link-invalid.tsx`,
          'export const View = () => <a href="/">Home</a>;\n',
        );
        samples.set(
          `${base}/native-link-valid.tsx`,
          'import Link from "next/link";\nexport const View = () => <><Link href="/">Home</Link><a href="https://example.test">External</a></>;\n',
        );
      }

      findings = lintSamples(directory, samples, 1);
    }, timeout);

    afterAll(() => removeFixture(tmpdir(), directory));

    for (const workspace of workspaces.filter((scope) =>
      scope.startsWith("apps/"),
    )) {
      it(`enforces nextjs/no-html-link-for-pages in ${workspace}`, () => {
        const base = `${workspace}/${appRouterRoot(workspace)}`;
        expect(
          findings.filter(
            (row) =>
              row.filename === `${base}/native-link-invalid.tsx` &&
              row.code === "next(no-html-link-for-pages)",
          ).length,
        ).toBeGreaterThan(0);
        expect(
          findings.filter(
            (row) =>
              row.filename === `${base}/native-link-valid.tsx` &&
              row.code === "next(no-html-link-for-pages)",
          ),
        ).toEqual([]);
      });
    }
  });

  for (const workspace of workspaces.filter((scope) =>
    scope.startsWith("apps/"),
  )) {
    it(`preserves generated exclusions in both cwd modes for ${workspace}`, async () => {
      const workspaceRoot = path.join(root, workspace);

      const invocation = lintInvocation({
        rootDir: root,
        cwd: workspaceRoot,
        args: ["."],
      });

      for (const cwd of [workspaceRoot, invocation.cwd]) {
        const eslint = new ESLint({
          cwd,
          overrideConfigFile: invocation.configFile,
        });

        for (const filename of [
          "next-env.d.ts",
          "out/generated.js",
          ".next/generated.js",
          "dist/generated.js",
        ]) {
          expect(
            await eslint.isPathIgnored(path.join(workspaceRoot, filename)),
            `${cwd}: ${filename}`,
          ).toBe(true);
        }

        expect(
          await eslint.isPathIgnored(path.join(workspaceRoot, "app/page.tsx")),
        ).toBe(false);
      }
    });
  }
});
