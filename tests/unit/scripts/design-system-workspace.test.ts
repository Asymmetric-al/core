import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { lintInvocation } from "../../../tooling/eslint-config/lint.mjs";
import { uiWorkspaces } from "../../../tooling/eslint-config/ui-workspaces.mjs";
import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";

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
  it("covers every workspace the UI bridge lints", () => {
    expect(workspaces).toEqual(uiWorkspaces);
  });

  it.each(workspaces)(
    "runs typed Oxlint and then the UI bridge from the lint script of %s",
    (workspace) => {
      const manifest = z
        .object({ scripts: z.object({ lint: z.string() }) })
        .parse(
          JSON.parse(
            readFileSync(path.join(root, workspace, "package.json"), "utf-8"),
          ),
        );

      expect(manifest.scripts.lint).toBe(
        "node ../../tooling/quality/lint.mts --typed . && node ../../tooling/eslint-config/lint.mjs",
      );
    },
  );

  it("runs typed Oxlint over the whole tree first, then the three bridges, from the root lint script, which the CI lint job runs", () => {
    const manifest = z
      .object({ scripts: z.object({ lint: z.string() }) })
      .parse(
        JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8")),
      );

    expect(manifest.scripts.lint.split(" && ")).toEqual([
      "node tooling/quality/lint.mts --typed",
      "bun run lint:residual",
      "bun run lint:query",
      "bun run lint:ui",
    ]);
    expect(
      loadWorkflowJobs(".github/workflows/ci.yml").lint?.steps?.map(
        (step) => step.run,
      ),
    ).toContain("bun run lint");
  });

  it.each(workspaces)(
    "points the UI bridge at %s alone when its lint script passes no paths",
    (workspace) => {
      const invocation = lintInvocation({
        rootDir: root,
        cwd: path.join(root, workspace),
        args: [],
      });

      expect(invocation.workspaces).toEqual([workspace]);
      expect(invocation.args).toEqual([
        "--no-config-lookup",
        "--config",
        path.join(root, "tooling/quality/eslint-ui.config.mjs"),
        "--exit-on-fatal-error",
        "--max-warnings",
        "0",
        "--suppressions-location",
        path.join(root, "tooling/eslint-config/suppressions.json"),
        path.join(root, workspace),
      ]);
    },
  );

  it.each(workspaces)(
    "preserves the TypeScript parser and all six shadcn rules for %s",
    async (workspace) => {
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

      const effective = z
        .object({
          languageOptions: z.object({
            parser: z.object({ meta: z.object({ name: z.string() }) }),
          }),
          rules: z.record(z.string(), z.array(z.unknown())),
        })
        .parse(
          await eslint.calculateConfigForFile(
            path.join(workspaceRoot, "components/new-consumer.tsx"),
          ),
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
        expect(effective.rules[`shadcn/${name}`]?.[0]).toBe(2);
      }
    },
  );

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

    it.each(workspaces.filter((scope) => scope.startsWith("apps/")))(
      "enforces nextjs/no-html-link-for-pages in %s",
      (workspace) => {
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
      },
    );
  });

  it.each(workspaces.filter((scope) => scope.startsWith("apps/")))(
    "preserves generated exclusions in both cwd modes for %s",
    async (workspace) => {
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
          await expect(
            eslint.isPathIgnored(path.join(workspaceRoot, filename)),
            `${cwd}: ${filename}`,
          ).resolves.toBe(true);
        }

        await expect(
          eslint.isPathIgnored(path.join(workspaceRoot, "app/page.tsx")),
        ).resolves.toBe(false);
      }
    },
  );
});
