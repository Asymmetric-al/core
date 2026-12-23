import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { diagnosticRule } from "../../fixtures/quality/diagnostic.ts";
import {
  invoke,
  policyFixture,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";
import testRules from "../../fixtures/quality/test-rule-examples.json" with { type: "json" };
import workspaceRules from "../../fixtures/quality/workspace-rule-examples.json" with { type: "json" };

// Fixtures live at lint-scopes/<fail|clean>/<repository path>.txt so the root lint and typecheck never read them.
const fixtures = path.join(root, "tests/fixtures/quality/lint-scopes");
const imports = "eslint/no-restricted-imports";

type Case = {
  scope: string;
  rule: string;
  fail: string;
  count: number;
  clean: string;
  also?: readonly string[];
};

// An import tier's clean twin sits at the same path and imports what the tier permits (VR-3). A framework scope's
// clean twin is the failing source unchanged, placed outside the scope. Counts are one per matching ban: like ESLint,
// Oxlint reports a cross-app path once for the relative-depth group and once for the named-app group.
const cases: Case[] = [
  {
    scope: "tier 0 (packages)",
    rule: imports,
    fail: "packages/lib/boundary.ts",
    count: 6,
    clean: "packages/lib/boundary.ts",
  },
  {
    scope: "tier 0 motion modules",
    rule: imports,
    fail: "packages/lib/motion.ts",
    count: 8,
    clean: "packages/lib/motion.ts",
  },
  {
    scope: "tier 1 (apps)",
    rule: imports,
    fail: "apps/admin/lib/boundary.ts",
    count: 5,
    clean: "apps/admin/lib/boundary.ts",
  },
  {
    scope: "tier 1 Payload admin UI",
    rule: imports,
    fail: "apps/admin/src/cms-ui/boundary.ts",
    count: 6,
    clean: "apps/admin/src/cms-ui/boundary.ts",
  },
  {
    scope: "tier 2 (app components)",
    rule: imports,
    fail: "apps/donor/components/boundary.ts",
    count: 4,
    clean: "apps/donor/components/boundary.ts",
  },
  {
    scope: "tier 2 (shared UI)",
    rule: imports,
    fail: "packages/ui/components/boundary.ts",
    count: 4,
    clean: "packages/ui/components/boundary.ts",
  },
  {
    scope: "tier 2 table boundary",
    rule: imports,
    fail: "packages/ui/components/shadcn/data-table/tanstack.ts",
    count: 5,
    clean: "packages/ui/components/shadcn/data-table/tanstack.ts",
  },
  {
    scope: "public-content contract",
    rule: imports,
    fail: "packages/api/src/cms/public/boundary.ts",
    count: 5,
    clean: "packages/api/src/cms/public/boundary.ts",
  },
  {
    scope: "tier 3 (app route handlers)",
    rule: imports,
    fail: "apps/missionary/app/api/boundary/route.ts",
    count: 8,
    clean: "apps/missionary/app/api/boundary/route.ts",
  },
  {
    scope: "tier 3 (Supabase SSR in app route handlers)",
    rule: imports,
    fail: "apps/donor/app/api/boundary/route.ts",
    count: 8,
    clean: "apps/donor/app/api/boundary/route.ts",
  },
  {
    scope: "tier 3 health probe",
    rule: imports,
    fail: "apps/admin/app/api/health/route.ts",
    count: 5,
    clean: "apps/admin/app/api/health/route.ts",
  },
  {
    scope: "fulfilSitePublish (package code)",
    rule: imports,
    fail: "packages/api/src/cms/publish/caller.ts",
    count: 4,
    clean: "packages/api/src/cms/publish/caller.ts",
  },
  {
    scope: "fulfilSitePublish (app code)",
    rule: imports,
    fail: "apps/admin/src/cms/caller.ts",
    count: 4,
    clean: "apps/admin/src/cms/caller.ts",
  },
  {
    scope: "fulfilSitePublish (the publish endpoint)",
    rule: imports,
    fail: "apps/admin/src/cms/publish-endpoints.ts",
    count: 5,
    clean: "apps/admin/src/cms/publish-endpoints.ts",
  },
  {
    scope: "fulfilSitePublish (package unit test)",
    rule: imports,
    fail: "packages/api/src/cms/publish/fulfil.test.ts",
    count: 6,
    clean: "packages/api/src/cms/publish/fulfil.test.ts",
  },
  {
    scope: "fulfilSitePublish (app unit test)",
    rule: imports,
    fail: "apps/admin/lib/publish.test.ts",
    count: 5,
    clean: "apps/admin/lib/publish.test.ts",
  },
  {
    scope: "fulfilSitePublish (tooling unit test)",
    rule: imports,
    fail: "tooling/quality/publish.test.ts",
    count: 5,
    clean: "tooling/quality/publish.test.ts",
  },
  {
    scope: "fulfilSitePublish (a helper in a package's tests directory)",
    rule: imports,
    fail: "packages/api/tests/unit/helpers/publish.ts",
    count: 4,
    clean: "packages/api/tests/unit/helpers/publish.ts",
  },
  {
    scope: "provider mail sender (packages)",
    rule: imports,
    fail: "packages/api/src/giving/sender.ts",
    count: 9,
    clean: "packages/api/src/email/gateway-core.ts",
  },
  {
    scope: "provider mail sender (route handlers)",
    rule: imports,
    fail: "apps/admin/app/api/sender/route.ts",
    count: 9,
    clean: "packages/email/resend/sdk.ts",
  },
  {
    scope: "fulfilSitePublish (UI-layer unit test)",
    rule: imports,
    fail: "apps/admin/features/publish.test.tsx",
    count: 4,
    clean: "apps/admin/features/publish.test.tsx",
  },
  ...["apps/admin/lib", "apps/donor/lib", "apps/missionary/lib"].map(
    (directory) => ({
      scope: `Next (${directory.split("/")[1]})`,
      rule: "nextjs/no-assign-module-variable",
      fail: `${directory}/next-scope.ts`,
      count: 1,
      clean: "packages/lib/next-scope.ts",
    }),
  ),
  {
    scope: "React JSX",
    rule: "jsx-a11y/alt-text",
    fail: "packages/ui/components/react-scope.tsx",
    count: 1,
    clean: "scripts/react-scope.tsx",
  },
  ...["tests/unit", "packages/api/tests/unit", "packages/auth/src"].map(
    (directory) => ({
      scope: `Vitest (${directory})`,
      rule: "vitest/no-identical-title",
      fail: `${directory}/vitest-scope.test.ts`,
      count: 1,
      clean: "tests/integration/vitest-scope.test.ts",
    }),
  ),
  ...["tests/e2e", "tests/perf", "tests/fixtures/base-ui-compliance/specs"].map(
    (directory) => ({
      scope: `Playwright (${directory})`,
      rule: "playwright/no-wait-for-timeout",
      fail: `${directory}/playwright-scope.spec.ts`,
      count: 1,
      clean: "tests/integration/playwright-scope.spec.ts",
    }),
  ),
  {
    scope: "an imported binding exported through a local alias",
    rule: "unicorn/prefer-export-from",
    fail: "packages/lib/reexport.ts",
    count: 1,
    clean: "packages/lib/reexport.ts",
  },
  {
    scope: "a redundant undefined (decision 6.14)",
    rule: "unicorn/no-useless-undefined",
    fail: "packages/lib/no-op.ts",
    count: 2,
    clean: "packages/lib/no-op.ts",
  },
  {
    scope: "an empty arrow, never Core's no-op (decision 6.14)",
    rule: "eslint/no-empty-function",
    fail: "packages/lib/empty-arrow.ts",
    count: 1,
    clean: "packages/lib/no-op.ts",
  },
  ...["packages/api/src", "tests/support"].map((directory) => ({
    scope: `a value import used only as a type (${directory})`,
    rule: "typescript/consistent-type-imports",
    fail: `${directory}/type-imports.ts`,
    count: 1,
    clean: `${directory}/type-imports.ts`,
  })),
  {
    scope: "a path built from import.meta.url at the root",
    rule: "unicorn/prefer-import-meta-properties",
    fail: "meta-paths.mts",
    count: 1,
    clean: "meta-paths.mts",
  },
  {
    scope: "a bitwise truncation in a package",
    rule: "unicorn/prefer-math-trunc",
    fail: "packages/config/truncate.ts",
    count: 1,
    clean: "packages/config/truncate.ts",
  },
  {
    scope: "a negated condition in a package",
    rule: "unicorn/no-negated-condition",
    fail: "packages/config/negated.ts",
    count: 1,
    clean: "packages/config/negated.ts",
  },
  {
    scope: "M1 readable spacing before return",
    rule: "anti-slop/require-readable-spacing",
    fail: "packages/lib/readable-spacing.ts",
    count: 1,
    clean: "packages/lib/readable-spacing.ts",
  },
  ...[
    "apps/admin/lib",
    "packages/api/src",
    "packages/auth",
    "packages/missionary",
    "packages/ui/lib",
    "scripts",
  ].map((directory) => ({
    scope: `M1 import spacing (${directory})`,
    rule: "import/newline-after-import",
    fail: `${directory}/import-spacing.ts`,
    count: 1,
    clean: `${directory}/import-spacing.ts`,
    also: ["anti-slop/require-readable-spacing"],
  })),
];

// Root tests and scripts are outside every tier: they import app code and motion/react directly.
const outside = ["tests/support/boundary.ts"];

type Tree = "fail" | "clean";

type Finding = { file: string; rule: string; line: number };

type Run = { status: number | null; files: number; findings: Finding[] };

type Labelled = { span: { line: number } };

type Diagnostic = { filename: string; labels: Labelled[] };

type Report = { number_of_files: number; diagnostics: unknown[] };

function isReport(value: unknown): value is Report {
  return (
    typeof value === "object" &&
    value !== null &&
    "number_of_files" in value &&
    typeof value.number_of_files === "number" &&
    "diagnostics" in value &&
    Array.isArray(value.diagnostics)
  );
}

function isLabelled(value: unknown): value is Labelled {
  return (
    typeof value === "object" &&
    value !== null &&
    "span" in value &&
    typeof value.span === "object" &&
    value.span !== null &&
    "line" in value.span &&
    typeof value.span.line === "number"
  );
}

function isDiagnostic(value: unknown): value is Diagnostic {
  return (
    typeof value === "object" &&
    value !== null &&
    "filename" in value &&
    typeof value.filename === "string" &&
    "labels" in value &&
    Array.isArray(value.labels) &&
    value.labels.every(isLabelled)
  );
}

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesUnder(path.join(directory, entry.name))
      : [path.join(directory, entry.name)],
  );
}

function treeFiles(tree: Tree) {
  const base = path.join(fixtures, tree);

  return filesUnder(base)
    .map((file) =>
      path
        .relative(base, file)
        .split(path.sep)
        .join("/")
        .replace(/\.txt$/, ""),
    )
    .sort();
}

function source(tree: Tree, file: string) {
  return readFileSync(path.join(fixtures, tree, `${file}.txt`), "utf-8");
}

function readFinding(diagnostic: unknown): Finding {
  const label = isDiagnostic(diagnostic) ? diagnostic.labels[0] : undefined;

  if (!label || !isDiagnostic(diagnostic)) {
    throw new Error(`Unexpected diagnostic: ${JSON.stringify(diagnostic)}`);
  }

  return {
    file: diagnostic.filename.replaceAll("\\", "/"),
    rule: diagnosticRule(diagnostic),
    line: label.span.line,
  };
}

function report(output: string, status: number | null): Run {
  const parsed: unknown = JSON.parse(output);

  if (!isReport(parsed)) {
    throw new Error(`Expected an Oxlint JSON report: ${output.slice(0, 1200)}`);
  }

  return {
    status,
    files: parsed.number_of_files,
    findings: parsed.diagnostics.map(readFinding),
  };
}

const directories: string[] = [];

function writeProgram(directory: string, workspace: string) {
  mkdirSync(path.join(directory, workspace), { recursive: true });
  writeFileSync(
    path.join(directory, workspace, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        types: [],
      },
      include: ["*.ts"],
    }),
  );
}

const envAssertion =
  "export const env = process.env as Record<string, string>;\n";

function lintRootFiles(sources: Record<string, string>): Run {
  const directory = policyFixture();

  directories.push(directory);

  for (const file of [
    "tsconfig.json",
    "tsconfig.root.json",
    "tooling/typescript-config/base.json",
  ]) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(directory, file));
  }

  for (const [file, text] of Object.entries(sources)) {
    if (file.includes("/")) {
      writeProgram(directory, path.posix.dirname(file));
    }

    writeFileSync(path.join(directory, file), text);
  }

  const result = invoke(
    ["--typed", "--format", "json", ...Object.keys(sources)],
    directory,
    path.join(directory, "tooling/quality/lint.mts"),
  );

  const run = report(result.stdout, result.status);

  return {
    ...run,
    findings: run.findings.toSorted(
      (left, right) =>
        left.file.localeCompare(right.file) || left.line - right.line,
    ),
  };
}

type Seed = {
  rule: string;
  file: string;
  fail: string;
  clean: string;
  typed?: boolean;
};

function seedMisses(seeds: readonly Seed[]): string[] {
  const directory = policyFixture();

  directories.push(directory);

  const programs = new Set(
    seeds.flatMap((seed) => (seed.typed ? [path.dirname(seed.file)] : [])),
  );

  for (const workspace of programs) {
    writeProgram(directory, workspace);
  }

  const launcher = path.join(directory, "tooling/quality/lint.mts");

  const runBatch = (
    batch: readonly Seed[],
    mode: "fail" | "clean",
    typed: boolean,
  ) => {
    for (const item of batch) {
      const target = path.join(directory, item.file);

      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, item[mode]);
    }

    const result = invoke(
      [
        ...(typed ? ["--typed"] : []),
        "--format",
        "json",
        ...batch.map((item) => item.file),
      ],
      directory,
      launcher,
    );

    return report(result.stdout, result.status);
  };

  const misses: string[] = [];

  for (const typed of [false, true]) {
    const batch = seeds.filter((item) => (item.typed ?? false) === typed);

    if (batch.length === 0) {
      continue;
    }

    const failed = runBatch(batch, "fail", typed);

    for (const item of batch) {
      const fired = failed.findings.some(
        (finding) => finding.file === item.file && finding.rule === item.rule,
      );

      if (!fired) {
        misses.push(`${item.rule} stayed silent on ${item.file}`);
      }
    }

    for (const finding of runBatch(batch, "clean", typed).findings) {
      misses.push(
        `${finding.rule} fired on clean ${finding.file}:${finding.line}`,
      );
    }
  }

  return misses;
}

function lint(tree: Tree): Run {
  const directory = policyFixture();
  directories.push(directory);

  const targets = treeFiles(tree);

  for (const file of targets) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    copyFileSync(
      path.join(fixtures, tree, `${file}.txt`),
      path.join(directory, file),
    );
  }

  const result = spawnSync(
    process.execPath,
    ["tooling/quality/lint.mts", "--format", "json", ...targets],
    {
      cwd: directory,
      encoding: "utf-8",
      env: { ...process.env, CORE_LINT_PARALLEL: "1" },
      maxBuffer: 64 * 1024 * 1024,
      shell: false,
      timeout: timeout - 10_000,
    },
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0 && result.status !== 1) {
    throw new Error(
      `Launcher failed (${result.status}): ${result.stderr || result.stdout.slice(0, 1200)}`,
    );
  }

  return report(result.stdout, result.status);
}

describe("lint scopes through the real root config", () => {
  let fail: Run;
  let clean: Run;

  beforeAll(() => {
    fail = lint("fail");
    clean = lint("clean");
  }, 2 * timeout);

  afterAll(() => {
    for (const directory of directories) {
      removeFixture(tmpdir(), directory);
    }
  });

  it(
    "checks inferred JavaScript promises, arrays and awaited values",
    () => {
      const file = "scripts/promises.mjs";
      const array = "scripts/array.mjs";

      const result = lintRootFiles({
        [array]: [
          "export const items = [1, 2];",
          "",
          "delete items[0];",
          "",
          "for (const key in items) {",
          "  if (Object.hasOwn(items, key)) {",
          "    console.log(key);",
          "  }",
          "}",
          "",
          "const count = items.length;",
          "",
          "export const value = await count;",
        ].join("\n"),
        [file]:
          "void Promise.resolve(1);\n\n[1].forEach(async (n) => { await Promise.resolve(n); });\n",
      });

      expect(result.findings).toEqual(
        expect.arrayContaining([
          { file, line: 1, rule: "typescript/no-floating-promises" },
          { file, line: 3, rule: "typescript/no-misused-promises" },
          { file: array, line: 3, rule: "typescript/no-array-delete" },
          { file: array, line: 5, rule: "typescript/no-for-in-array" },
          { file: array, line: 13, rule: "typescript/await-thenable" },
        ]),
      );
    },
    timeout,
  );

  it(
    "rejects a plain object in place of a class instance under typed lint",
    () => {
      const directory = policyFixture();

      directories.push(directory);

      const file = "packages/probe/instance.ts";
      const launcher = path.join(directory, "tooling/quality/lint.mts");

      writeProgram(directory, "packages/probe");

      const check = (initializer: string) => {
        writeFileSync(
          path.join(directory, file),
          `class Counter { value = 0; }\n\nexport const counter: Counter = ${initializer};\n`,
        );

        const result = invoke(
          ["--typed", "--format", "json", file],
          directory,
          launcher,
        );

        return report(result.stdout, result.status);
      };

      expect(check("{ value: 0 }")).toEqual({
        status: 1,
        files: 1,
        findings: [
          {
            file,
            rule: "typescript/no-unsafe-class-instance-assignment",
            line: 3,
          },
        ],
      });
      expect(check("new Counter()")).toEqual({
        status: 0,
        files: 1,
        findings: [],
      });
    },
    2 * timeout,
  );

  it(
    "checks root configuration files against tsconfig.root.json and leaves a workspace file in its own program",
    () => {
      const probe =
        'export const readValue = (): Promise<number> => Promise.resolve(42);\n\nreadValue();\n\nconst counts: number[] = [1];\n\nexport const label = counts[0] ? "some" : "none";\n';

      expect(
        lintRootFiles({
          "probe.config.ts": probe,
          "packages/probe/promise.ts": probe,
        }),
      ).toEqual({
        status: 1,
        files: 2,
        findings: [
          {
            file: "packages/probe/promise.ts",
            rule: "typescript/no-floating-promises",
            line: 3,
          },
          {
            file: "probe.config.ts",
            rule: "typescript/no-floating-promises",
            line: 3,
          },
          {
            file: "probe.config.ts",
            rule: "typescript/strict-boolean-expressions",
            line: 7,
          },
        ],
      });
    },
    2 * timeout,
  );

  it(
    "turns off only the unsafe assertion rule in the three Playwright configs that clear inherited variables",
    () => {
      expect(
        lintRootFiles({
          "playwright.guest-giving.config.ts": `${envAssertion}\nexport const readValue = (): Promise<number> => Promise.resolve(42);\n\nreadValue();\n`,
        }),
      ).toEqual({
        status: 1,
        files: 1,
        findings: [
          {
            file: "playwright.guest-giving.config.ts",
            rule: "typescript/no-floating-promises",
            line: 5,
          },
        ],
      });
    },
    2 * timeout,
  );

  it(
    "reports the unsafe assertion in any other root configuration file",
    () => {
      expect(
        lintRootFiles({ "playwright.probe.config.ts": envAssertion }),
      ).toEqual({
        status: 1,
        files: 1,
        findings: [
          {
            file: "playwright.probe.config.ts",
            rule: "typescript/no-unsafe-type-assertion",
            line: 1,
          },
        ],
      });
    },
    2 * timeout,
  );

  it("has a fixture for every case and a case for every fixture", () => {
    expect(treeFiles("fail")).toEqual(
      [...new Set(cases.map((item) => item.fail))].sort(),
    );
    expect(treeFiles("clean")).toEqual(
      [...new Set([...cases.map((item) => item.clean), ...outside])].sort(),
    );
  });

  it("lints every fixture rather than ignoring it", () => {
    expect(fail.files).toBe(treeFiles("fail").length);
    expect(clean.files).toBe(treeFiles("clean").length);
  });

  it("exercises value, type, re-export and dynamic imports in every tier fixture (VR-3)", () => {
    const forms = {
      value: /^import \{/m,
      type: /^import type \{/m,
      reexport: /^export \{[^}]+\} from /m,
      dynamic: /\bimport\("/,
    };

    const missing = cases
      .flatMap((item) =>
        item.rule === imports
          ? [`fail/${item.fail}`, `clean/${item.clean}`]
          : [],
      )
      .flatMap((fixture) => {
        const text = readFileSync(
          path.join(fixtures, `${fixture}.txt`),
          "utf-8",
        );

        return Object.entries(forms)
          .filter(([, pattern]) => !pattern.test(text))
          .map(([form]) => `${fixture}: ${form}`);
      });

    expect(missing).toEqual([]);
  });

  it.each(cases)(
    "$scope: the failing fixture reports only $rule",
    ({ rule, fail: file, count, also = [] }) => {
      const findings = fail.findings.filter((item) => item.file === file);

      expect(findings.map((item) => item.rule)).toEqual([
        ...Array.from({ length: count }, () => rule),
        ...also,
      ]);

      if (rule !== imports) {
        return;
      }

      const lines = source("fail", file)
        .split("\n")
        .flatMap((text, index) =>
          / from "|\bimport\("/.test(text) ? [index + 1] : [],
        );

      const reported = new Set(findings.map((item) => item.line));

      expect([...reported].sort((a, b) => a - b)).toEqual(lines);
    },
  );

  it("reports nothing in the failing tree beyond the cases", () => {
    const files = new Set(cases.map((item) => item.fail));

    expect(fail.status).toBe(1);
    expect(fail.findings.filter((item) => !files.has(item.file))).toEqual([]);
  });

  it("reports nothing on any clean twin, including code outside every tier", () => {
    expect(clean.findings).toEqual([]);
    expect(clean.status).toBe(0);
  });

  it(
    "enforces all 46 rules enabled in M2 (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "eslint/arrow-body-style",
          file: "packages/probe/arrow-body.ts",
          fail: "export const inc = (n: number) => {\n  return n + 1;\n};\n",
          clean: "export const inc = (n: number) => n + 1;\n",
        },
        {
          rule: "eslint/no-case-declarations",
          file: "packages/probe/no-case-declarations.ts",
          fail: "export function pickCase(value: number): number {\n  switch (value) {\n    case 1:\n      const next = value + 1;\n      return next;\n    default:\n      return 0;\n  }\n}\n",
          clean:
            "export function pickCase(value: number): number {\n  switch (value) {\n    case 1: {\n      const next = value + 1;\n\n      return next;\n    }\n\n    default: {\n      return 0;\n    }\n  }\n}\n",
        },
        {
          rule: "eslint/no-else-return",
          file: "packages/probe/no-else-return.ts",
          fail: "export function pick(flag: boolean): number {\n  if (flag) {\n    return 1;\n  } else {\n    return 2;\n  }\n}\n",
          clean:
            "export function pick(flag: boolean): number {\n  if (flag) {\n    return 1;\n  }\n\n  return 2;\n}\n",
        },
        {
          rule: "eslint/object-shorthand",
          file: "packages/probe/object-shorthand.ts",
          fail: "export function wrap(value: number) {\n  return { value: value };\n}\n",
          clean:
            "export function wrap(value: number) {\n  return { value };\n}\n",
        },
        {
          rule: "eslint/one-var",
          file: "packages/probe/one-var.ts",
          fail: "export const a = 1,\n  b = 2;\n",
          clean: "export const a = 1;\nexport const b = 2;\n",
        },
        {
          rule: "eslint/prefer-object-has-own",
          file: "packages/probe/has-own.ts",
          fail: "export function hasKey(target: Record<string, number>, key: string) {\n  return Object.prototype.hasOwnProperty.call(target, key);\n}\n",
          clean:
            "export function hasKey(target: Record<string, number>, key: string) {\n  return Object.hasOwn(target, key);\n}\n",
        },
        {
          rule: "eslint/prefer-template",
          file: "packages/probe/prefer-template.ts",
          fail: 'export function greet(name: string) {\n  return "hello " + name;\n}\n',
          clean: `export function greet(name: string) {\n  return \`hello \${name}\`;\n}\n`,
        },
        {
          rule: "eslint/unicode-bom",
          file: "packages/probe/unicode-bom.ts",
          fail: "\uFEFFexport const bomValue = 1;\n",
          clean: "export const bomValue = 1;\n",
        },
        {
          rule: "import/consistent-type-specifier-style",
          file: "packages/probe/type-specifier.ts",
          fail: 'import { type Stats, existsSync } from "node:fs";\n\nexport const check = (s: Stats, p: string) => existsSync(p) && s.size > 0;\n',
          clean:
            'import { existsSync } from "node:fs";\nimport type { Stats } from "node:fs";\n\nexport const check = (s: Stats, p: string) => existsSync(p) && s.size > 0;\n',
        },
        {
          rule: "import/no-empty-named-blocks",
          file: "packages/probe/empty-named.ts",
          fail: 'import {} from "node:fs";\n\nexport const emptyNamed = 1;\n',
          clean: "export const emptyNamed = 1;\n",
        },
        {
          rule: "react/jsx-curly-brace-presence",
          file: "packages/probe/jsx-curly.tsx",
          fail: 'export function Badge() {\n  return <span title={"ok"}>ok</span>;\n}\n',
          clean:
            'export function Badge() {\n  return <span title="ok">ok</span>;\n}\n',
        },
        {
          rule: "typescript/array-type",
          file: "packages/probe/array-type.ts",
          fail: "export type Names = Array<string>;\n",
          clean: "export type Names = string[];\n",
        },
        {
          rule: "typescript/consistent-type-exports",
          file: "packages/probe/type-exports.ts",
          typed: true,
          fail: "type Item = { id: string };\n\nexport { Item };\n",
          clean: "type Item = { id: string };\n\nexport type { Item };\n",
        },
        {
          rule: "typescript/dot-notation",
          file: "packages/probe/dot-notation.ts",
          typed: true,
          fail: 'export function readId(item: { id: string }) {\n  return item["id"];\n}\n',
          clean:
            "export function readId(item: { id: string }) {\n  return item.id;\n}\n",
        },
        {
          rule: "typescript/no-import-type-side-effects",
          file: "packages/probe/import-type-side-effects.ts",
          fail: 'import { type Stats } from "node:fs";\n\nexport type SizeFn = (s: Stats) => number;\n',
          clean:
            'import type { Stats } from "node:fs";\n\nexport type SizeFn = (s: Stats) => number;\n',
        },
        {
          rule: "typescript/no-unnecessary-type-arguments",
          file: "packages/probe/unnecessary-type-arg.ts",
          typed: true,
          fail: "function box<T = number>(value: T) {\n  return value;\n}\n\nexport const boxed = box<number>(1);\n",
          clean:
            "function box<T = number>(value: T) {\n  return value;\n}\n\nexport const boxed = box(1);\n",
        },
        {
          rule: "typescript/prefer-function-type",
          file: "packages/probe/prefer-fn-type.ts",
          fail: "export interface Handler {\n  (value: string): number;\n}\n",
          clean: "export type Handler = (value: string) => number;\n",
        },
        {
          rule: "typescript/prefer-readonly",
          file: "packages/probe/prefer-readonly.ts",
          typed: true,
          fail: 'export class Box {\n  private label = "a";\n\n  read() {\n    return this.label;\n  }\n}\n',
          clean:
            'export class Box {\n  private readonly label = "a";\n\n  read() {\n    return this.label;\n  }\n}\n',
        },
        {
          rule: "typescript/prefer-reduce-type-parameter",
          file: "packages/probe/prefer-reduce-type.ts",
          typed: true,
          fail: "export const counts = [1, 2].reduce((acc, n) => {\n  acc.push(n);\n\n  return acc;\n}, [] as number[]);\n",
          clean: "export const counts = [1, 2];\n",
        },
        {
          rule: "unicorn/catch-error-name",
          file: "packages/probe/catch-name.ts",
          fail: "export function parse(text: string): string {\n  try {\n    return String(JSON.parse(text));\n  } catch (err) {\n    return String(err);\n  }\n}\n",
          clean:
            "export function parse(text: string): string {\n  try {\n    return String(JSON.parse(text));\n  } catch (error) {\n    return String(error);\n  }\n}\n",
        },
        {
          rule: "unicorn/consistent-assert",
          file: "packages/probe/consistent-assert.ts",
          fail: 'import assert from "node:assert";\n\nexport function ensure(ok: boolean) {\n  assert(ok);\n}\n',
          clean:
            'import assert from "node:assert";\n\nexport function ensure(ok: boolean) {\n  assert.ok(ok);\n}\n',
        },
        {
          rule: "unicorn/consistent-date-clone",
          file: "packages/probe/date-clone.ts",
          fail: "export function cloneDate(date: Date) {\n  return new Date(date.getTime());\n}\n",
          clean:
            "export function cloneDate(date: Date) {\n  return new Date(date);\n}\n",
        },
        {
          rule: "unicorn/consistent-existence-index-check",
          file: "packages/probe/index-check.ts",
          fail: "export function missing(items: string[], target: string) {\n  const idx = items.indexOf(target);\n\n  return idx < 0;\n}\n",
          clean:
            "export function missing(items: string[], target: string) {\n  const idx = items.indexOf(target);\n\n  return idx === -1;\n}\n",
        },
        {
          rule: "unicorn/escape-case",
          file: "packages/probe/escape-case.ts",
          fail: 'export const ch = "\\u00a9";\n',
          clean: 'export const ch = "\\u00A9";\n',
        },
        {
          rule: "unicorn/explicit-timer-delay",
          file: "packages/probe/timer-delay.ts",
          fail: "export function defer(fn: () => void) {\n  return setTimeout(fn);\n}\n",
          clean:
            "export function defer(fn: () => void) {\n  return setTimeout(fn, 0);\n}\n",
        },
        {
          rule: "unicorn/no-hex-escape",
          file: "packages/probe/no-hex-escape.ts",
          fail: 'export const bell = "\\x1B";\n',
          clean: 'export const bell = "\\u001B";\n',
        },
        {
          rule: "unicorn/no-typeof-undefined",
          file: "packages/probe/no-typeof-undefined.ts",
          fail: 'export function isMissing(value: string | undefined) {\n  return typeof value === "undefined";\n}\n',
          clean:
            "export function isMissing(value: string | undefined) {\n  return value === undefined;\n}\n",
        },
        {
          rule: "unicorn/no-useless-promise-resolve-reject",
          file: "packages/probe/useless-resolve.ts",
          fail: "export async function answer() {\n  return Promise.resolve(42);\n}\n",
          clean: "export async function answer() {\n  return 42;\n}\n",
        },
        {
          rule: "unicorn/no-zero-fractions",
          file: "packages/probe/zero-fractions.ts",
          fail: "export const whole = 1.0;\n",
          clean: "export const whole = 1;\n",
        },
        {
          rule: "unicorn/numeric-separators-style",
          file: "packages/probe/numeric-sep.ts",
          fail: "export const budget = 100000;\n",
          clean: "export const budget = 100_000;\n",
        },
        {
          rule: "unicorn/prefer-date-now",
          file: "packages/probe/date-now.ts",
          fail: "export function nowMs() {\n  return new Date().getTime();\n}\n",
          clean: "export function nowMs() {\n  return Date.now();\n}\n",
        },
        {
          rule: "unicorn/prefer-node-protocol",
          file: "packages/probe/node-proto.ts",
          fail: 'import path from "path";\n\nexport const joined = path.join("a", "b");\n',
          clean:
            'import path from "node:path";\n\nexport const joined = path.join("a", "b");\n',
        },
        {
          rule: "unicorn/prefer-optional-catch-binding",
          file: "packages/probe/optional-catch.ts",
          fail: 'export function safeParse(text: string): string {\n  try {\n    return String(JSON.parse(text));\n  } catch (error) {\n    return "";\n  }\n}\n',
          clean:
            'export function safeParse(text: string): string {\n  try {\n    return String(JSON.parse(text));\n  } catch {\n    return "";\n  }\n}\n',
        },
        {
          rule: "unicorn/prefer-string-replace-all",
          file: "packages/probe/replace-all.ts",
          fail: 'export function cleanText(input: string) {\n  return input.replace(/a/g, "b");\n}\n',
          clean:
            'export function cleanText(input: string) {\n  return input.replaceAll("a", "b");\n}\n',
        },
        {
          rule: "unicorn/prefer-string-starts-ends-with",
          file: "packages/probe/starts-with.ts",
          fail: "export function startsWithA(input: string) {\n  return /^a/.test(input);\n}\n",
          clean:
            'export function startsWithA(input: string) {\n  return input.startsWith("a");\n}\n',
        },
        {
          rule: "unicorn/require-array-join-separator",
          file: "packages/probe/join-sep.ts",
          fail: "export function csv(items: string[]) {\n  return items.join();\n}\n",
          clean:
            'export function csv(items: string[]) {\n  return items.join(",");\n}\n',
        },
        {
          rule: "unicorn/switch-case-braces",
          file: "packages/probe/switch-braces.ts",
          fail: 'export function label(code: number) {\n  switch (code) {\n    case 1:\n      return "one";\n    default:\n      return "other";\n  }\n}\n',
          clean:
            'export function label(code: number) {\n  switch (code) {\n    case 1: {\n      return "one";\n    }\n\n    default: {\n      return "other";\n    }\n  }\n}\n',
        },
        {
          rule: "unicorn/text-encoding-identifier-case",
          file: "packages/probe/text-encoding.ts",
          fail: 'import { readFileSync } from "node:fs";\n\nexport function readText(file: string) {\n  return readFileSync(file, "utf8");\n}\n',
          clean:
            'import { readFileSync } from "node:fs";\n\nexport function readText(file: string) {\n  return readFileSync(file, "utf-8");\n}\n',
        },
        {
          rule: "unicorn/throw-new-error",
          file: "packages/probe/throw-new.ts",
          fail: 'export function boom(): never {\n  throw Error("boom");\n}\n',
          clean:
            'export function boom(): never {\n  throw new Error("boom");\n}\n',
        },
        {
          rule: "vitest/no-alias-methods",
          file: "tests/unit/m2-no-alias.test.ts",
          fail: 'import { expect, test, vi } from "vitest";\n\ntest("uses alias", () => {\n  const fn = vi.fn();\n  fn("report");\n  expect(fn).toBeCalledWith("report");\n});\n',
          clean:
            'import { expect, test, vi } from "vitest";\n\ntest("uses canonical", () => {\n  const fn = vi.fn();\n  fn("report");\n  expect(fn).toHaveBeenCalledWith("report");\n});\n',
        },
        {
          rule: "vitest/padding-around-after-all-blocks",
          file: "tests/unit/m2-pad-after-all.test.ts",
          fail: 'import { afterAll, describe, expect, it } from "vitest";\n\ndescribe("suite", () => {\n  const value = 1;\n  afterAll(() => undefined);\n\n  it("works", () => {\n    expect(value).toBe(1);\n  });\n});\n',
          clean:
            'import { afterAll, describe, expect, it } from "vitest";\n\ndescribe("suite", () => {\n  const value = 1;\n\n  afterAll(() => undefined);\n\n  it("works", () => {\n    expect(value).toBe(1);\n  });\n});\n',
        },
        {
          rule: "vitest/padding-around-test-blocks",
          file: "tests/unit/m2-pad-test.test.ts",
          fail: 'import { describe, expect, it } from "vitest";\n\ndescribe("suite", () => {\n  const value = 1;\n  it("works", () => {\n    expect(value).toBe(1);\n  });\n});\n',
          clean:
            'import { describe, expect, it } from "vitest";\n\ndescribe("suite", () => {\n  const value = 1;\n\n  it("works", () => {\n    expect(value).toBe(1);\n  });\n});\n',
        },
        {
          rule: "vitest/prefer-mock-promise-shorthand",
          file: "tests/unit/m2-mock-promise.test.ts",
          fail: 'import { expect, test, vi } from "vitest";\n\ntest("resolves", async () => {\n  const fn = vi.fn().mockReturnValue(Promise.resolve(1));\n  const value = await fn();\n  expect(value).toBe(1);\n});\n',
          clean:
            'import { expect, test, vi } from "vitest";\n\ntest("resolves", async () => {\n  const fn = vi.fn().mockResolvedValue(1);\n  const value = await fn();\n  expect(value).toBe(1);\n});\n',
        },
        {
          rule: "vitest/prefer-to-have-been-called-times",
          file: "tests/unit/m2-called-times.test.ts",
          fail: 'import { expect, test, vi } from "vitest";\n\ntest("counts calls", () => {\n  const fn = vi.fn();\n  fn();\n  fn();\n  expect(fn.mock.calls).toHaveLength(2);\n});\n',
          clean:
            'import { expect, test, vi } from "vitest";\n\ntest("counts calls", () => {\n  const fn = vi.fn();\n  fn();\n  fn();\n  expect(fn).toHaveBeenCalledTimes(2);\n});\n',
        },
        {
          rule: "vitest/prefer-to-have-length",
          file: "tests/unit/m2-have-length.test.ts",
          fail: 'import { expect, test } from "vitest";\n\ntest("checks length", () => {\n  expect([1, 2].length).toBe(2);\n});\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("checks length", () => {\n  expect([1, 2]).toHaveLength(2);\n});\n',
        },
        {
          rule: "vitest/prefer-todo",
          file: "tests/unit/m2-prefer-todo.test.ts",
          fail: 'import { test } from "vitest";\n\ntest("pending case");\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("checks a result", () => {\n  expect(Math.max(1, 2)).toBe(2);\n});\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces all 6 rules RS-scripts enabled, in a script (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "eslint/default-param-last",
          file: "scripts/probe/default-param-last.mjs",
          fail: 'export function greet(greeting = "hi", name) {\n  return [greeting, name].join(" ");\n}\n',
          clean:
            'export function greet(name, greeting = "hi") {\n  return [greeting, name].join(" ");\n}\n',
        },
        {
          rule: "eslint/sort-vars",
          file: "scripts/probe/sort-vars.mjs",
          fail: "export function rows(limit) {\n  const out = [];\n\n  for (let y = 0, k = 0; y < limit && k < 4; y += 10, k += 1) {\n    out.push(y);\n  }\n\n  return out;\n}\n",
          clean:
            "export function rows(limit) {\n  const out = [];\n\n  for (let k = 0, y = 0; y < limit && k < 4; y += 10, k += 1) {\n    out.push(y);\n  }\n\n  return out;\n}\n",
        },
        {
          rule: "jsdoc/require-param-description",
          file: "scripts/probe/require-param-description.mjs",
          fail: "/**\n * @param {number} value\n * @returns {number} Twice the value.\n */\nexport function double(value) {\n  return value * 2;\n}\n",
          clean:
            "/**\n * @param {number} value The number to double.\n * @returns {number} Twice the value.\n */\nexport function double(value) {\n  return value * 2;\n}\n",
        },
        {
          rule: "jsdoc/require-yields",
          file: "scripts/probe/require-yields.mjs",
          fail: "/**\n * @param {number} limit The bound, excluded.\n */\nexport function* below(limit) {\n  for (let index = 0; index < limit; index += 1) {\n    yield index;\n  }\n}\n",
          clean:
            "/**\n * @param {number} limit The bound, excluded.\n * @yields {number} Each whole number below the bound.\n */\nexport function* below(limit) {\n  for (let index = 0; index < limit; index += 1) {\n    yield index;\n  }\n}\n",
        },
        {
          rule: "unicorn/prefer-includes",
          file: "scripts/probe/prefer-includes.mjs",
          fail: "export function has(list, value) {\n  return list.indexOf(value) !== -1;\n}\n",
          clean:
            "export function has(list, value) {\n  return list.includes(value);\n}\n",
        },
        {
          rule: "unicorn/prefer-single-call",
          file: "scripts/probe/prefer-single-call.mjs",
          fail: "export function pair(list) {\n  list.push(1);\n  list.push(2);\n\n  return list;\n}\n",
          clean:
            "export function pair(list) {\n  list.push(1, 2);\n\n  return list;\n}\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces rules enabled in RS-* Wave 3 Batch 1 (VR-4)",
    () => {
      const directory = policyFixture();

      directories.push(directory);
      writeProgram(directory, "packages/probe");

      const launcher = path.join(directory, "tooling/quality/lint.mts");

      const seeds: readonly Seed[] = [
        {
          rule: "jsx-a11y/media-has-caption",
          file: "packages/probe/media-caption.tsx",
          fail: 'export function Clip() {\n  return <video src="/clip.mp4" />;\n}\n',
          clean:
            'export function Clip() {\n  return (\n    <video src="/clip.mp4">\n      <track kind="captions" src="/clip.vtt" />\n    </video>\n  );\n}\n',
        },
        {
          rule: "unicorn/prefer-default-parameters",
          file: "packages/probe/default-parameters.ts",
          fail: 'export function greet(name?: string): string {\n  const resolved = name || "friend";\n\n  return resolved;\n}\n',
          clean:
            'export function greet(name = "friend"): string {\n  return name;\n}\n',
        },
      ];

      const runBatch = (
        batch: readonly Seed[],
        mode: "fail" | "clean",
        typed: boolean,
      ) => {
        for (const item of batch) {
          const target = path.join(directory, item.file);

          mkdirSync(path.dirname(target), { recursive: true });
          writeFileSync(target, item[mode]);
        }

        const result = invoke(
          [
            ...(typed ? ["--typed"] : []),
            "--format",
            "json",
            ...batch.map((item) => item.file),
          ],
          directory,
          launcher,
        );

        return report(result.stdout, result.status);
      };

      const untypedFail = runBatch(seeds, "fail", false);

      for (const item of seeds) {
        const rules = untypedFail.findings
          .filter((entry) => entry.file === item.file)
          .map((entry) => entry.rule);

        expect(rules).toContain(item.rule);
      }

      const untypedClean = runBatch(seeds, "clean", false);

      expect(untypedClean.findings).toEqual([]);
    },
    timeout,
  );

  it(
    "enforces length matchers in browser specs and memo dependencies in components (VR-4)",
    () => {
      const directory = policyFixture();

      directories.push(directory);

      const launcher = path.join(directory, "tooling/quality/lint.mts");

      const seeds = [
        {
          rule: "playwright/prefer-to-have-length",
          file: "tests/e2e/have-length.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("counts rows", () => {\n  const rows = ["a", "b"];\n\n  expect(rows.length).toBe(2);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("counts rows", () => {\n  const rows = ["a", "b"];\n\n  expect(rows).toHaveLength(2);\n});\n',
        },
        {
          rule: "react/memo-dependencies",
          file: "packages/probe/memo-dependencies.tsx",
          fail: 'import { useCallback } from "react";\n\nexport function useSave(save: () => Promise<number>, done: () => void) {\n  return useCallback(async () => {\n    try {\n      return await save();\n    } finally {\n      done();\n    }\n  }, [save, done]);\n}\n',
          clean:
            'import { useCallback } from "react";\n\nexport function useSave(save: () => Promise<number>, done: () => void) {\n  return useCallback(async () => {\n    const value = await save();\n\n    done();\n\n    return value;\n  }, [save, done]);\n}\n',
        },
      ];

      const run = (mode: "fail" | "clean") => {
        for (const item of seeds) {
          const target = path.join(directory, item.file);

          mkdirSync(path.dirname(target), { recursive: true });
          writeFileSync(target, item[mode]);
        }

        const result = invoke(
          ["--format", "json", ...seeds.map((item) => item.file)],
          directory,
          launcher,
        );

        return report(result.stdout, result.status);
      };

      const failed = run("fail");

      expect(
        seeds.map((item) => ({
          file: item.file,
          rules: failed.findings
            .filter((diagnostic) => diagnostic.file === item.file)
            .map((diagnostic) => diagnostic.rule),
        })),
      ).toEqual(seeds.map((item) => ({ file: item.file, rules: [item.rule] })));
      expect(failed.status).toBe(1);
      expect(run("clean")).toEqual({ status: 0, files: 2, findings: [] });
    },
    2 * timeout,
  );

  it(
    "enforces the 4 rules RS-ui enabled (VR-4)",
    () => {
      const directory = policyFixture();

      directories.push(directory);
      writeProgram(directory, "packages/probe");

      const launcher = path.join(directory, "tooling/quality/lint.mts");

      const seeds = [
        {
          rule: "eslint/accessor-pairs",
          file: "packages/probe/accessor-pairs.ts",
          fail: "export class Box {\n  #value = 0;\n\n  set value(next: number) {\n    this.#value = next;\n  }\n\n  read() {\n    return this.#value;\n  }\n}\n",
          clean:
            "export class Box {\n  #value = 0;\n\n  get value() {\n    return this.#value;\n  }\n\n  set value(next: number) {\n    this.#value = next;\n  }\n}\n",
        },
        {
          rule: "eslint/eqeqeq",
          file: "packages/probe/strict-equality.ts",
          fail: 'export function isFirst(value: string): boolean {\n  return value == "1";\n}\n',
          clean:
            'export function isFirst(value: string): boolean {\n  return value === "1";\n}\n',
        },
        {
          rule: "jsx-a11y/heading-has-content",
          file: "packages/probe/heading-content.tsx",
          fail: "export function Title() {\n  return <h2 />;\n}\n",
          clean: "export function Title() {\n  return <h2>Partners</h2>;\n}\n",
        },
        {
          rule: "typescript/no-generated-empty-object-type",
          file: "packages/probe/generated-empty-object.ts",
          fail: 'export type Empty = Omit<{ id: string }, "id">;\n',
          clean:
            'export type Named = Pick<{ id: string; count: number }, "id">;\n',
        },
      ];

      const run = (mode: "fail" | "clean") => {
        for (const item of seeds) {
          const target = path.join(directory, item.file);

          mkdirSync(path.dirname(target), { recursive: true });
          writeFileSync(target, item[mode]);
        }

        const result = invoke(
          ["--typed", "--format", "json", ...seeds.map((item) => item.file)],
          directory,
          launcher,
        );

        return report(result.stdout, result.status);
      };

      const failed = run("fail");

      expect(
        seeds.map((item) => ({
          file: item.file,
          rules: failed.findings
            .filter((diagnostic) => diagnostic.file === item.file)
            .map((diagnostic) => diagnostic.rule),
        })),
      ).toEqual(seeds.map((item) => ({ file: item.file, rules: [item.rule] })));
      expect(failed.status).toBe(1);
      expect(run("clean")).toEqual({ status: 0, files: 4, findings: [] });
    },
    timeout,
  );

  it(
    "enforces the 10 rules RS-react, RS-accessibility and RS-tanstack-query enabled (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "query/exhaustive-deps",
          file: "packages/probe/query-key.ts",
          fail: 'import { useQuery } from "@tanstack/react-query";\n\nfunction loadMember(id: string): Promise<string> {\n  return Promise.resolve(id);\n}\n\nexport function useMember(id: string) {\n  return useQuery({\n    queryKey: ["member"],\n    queryFn: () => loadMember(id),\n  });\n}\n',
          clean:
            'import { useQuery } from "@tanstack/react-query";\n\nfunction loadMember(id: string): Promise<string> {\n  return Promise.resolve(id);\n}\n\nexport function useMember(id: string) {\n  return useQuery({\n    queryKey: ["member", id],\n    queryFn: () => loadMember(id),\n  });\n}\n',
        },
        {
          rule: "jsx-a11y/anchor-has-content",
          file: "packages/probe/anchor-content.tsx",
          fail: 'import type { ComponentProps } from "react";\n\nexport function Link(props: ComponentProps<"a">) {\n  return <a {...props} />;\n}\n',
          clean:
            'import type { ComponentProps } from "react";\n\nexport function Link({ children, ...props }: ComponentProps<"a">) {\n  return <a {...props}>{children}</a>;\n}\n',
        },
        {
          rule: "jsx-a11y/control-has-associated-label",
          file: "packages/probe/control-label.tsx",
          fail: 'export function Close({ onClose }: { onClose: () => void }) {\n  return <button type="button" onClick={onClose} />;\n}\n',
          clean:
            'export function Close({ onClose }: { onClose: () => void }) {\n  return (\n    <button type="button" onClick={onClose}>\n      Close\n    </button>\n  );\n}\n',
        },
        {
          rule: "jsx-a11y/label-has-associated-control",
          file: "packages/probe/label-control.tsx",
          fail: 'export function Name() {\n  return (\n    <div>\n      <label>Name</label>\n      <input id="name" />\n    </div>\n  );\n}\n',
          clean:
            'export function Name() {\n  return (\n    <div>\n      <label htmlFor="name">Name</label>\n      <input id="name" />\n    </div>\n  );\n}\n',
        },
        {
          rule: "jsx-a11y/no-static-element-interactions",
          file: "packages/probe/static-interaction.tsx",
          fail: "export function Open({ onOpen }: { onOpen: () => void }) {\n  return <div onClick={onOpen}>Open</div>;\n}\n",
          clean:
            'export function Open({ onOpen }: { onOpen: () => void }) {\n  return (\n    <button type="button" onClick={onOpen}>\n      Open\n    </button>\n  );\n}\n',
        },
        {
          rule: "react/jsx-no-useless-fragment",
          file: "packages/probe/useless-fragment.tsx",
          fail: "export function Label({ text }: { text: string }) {\n  return <>{text}</>;\n}\n",
          clean:
            "export function Label({ text }: { text: string }) {\n  return <span>{text}</span>;\n}\n",
        },
        {
          rule: "react/button-has-type",
          file: "packages/probe/button-type.tsx",
          fail: "export function Save({ onSave }: { onSave: () => void }) {\n  return <button onClick={onSave}>Save</button>;\n}\n",
          clean:
            'export function Save({ onSave }: { onSave: () => void }) {\n  return (\n    <button type="button" onClick={onSave}>\n      Save\n    </button>\n  );\n}\n',
        },
        {
          rule: "react/no-unstable-nested-components",
          file: "packages/probe/nested-component.tsx",
          fail: "export function List({ items }: { items: string[] }) {\n  function Row({ item }: { item: string }) {\n    return <li>{item}</li>;\n  }\n\n  return (\n    <ul>\n      {items.map((item) => (\n        <Row key={item} item={item} />\n      ))}\n    </ul>\n  );\n}\n",
          clean:
            "function Row({ item }: { item: string }) {\n  return <li>{item}</li>;\n}\n\nexport function List({ items }: { items: string[] }) {\n  return (\n    <ul>\n      {items.map((item) => (\n        <Row key={item} item={item} />\n      ))}\n    </ul>\n  );\n}\n",
        },
        {
          rule: "react/no-object-type-as-default-prop",
          file: "packages/probe/object-default-prop.tsx",
          fail: 'export function Tags({ tags = [] }: { tags?: string[] }) {\n  return <p>{tags.join(", ")}</p>;\n}\n',
          clean:
            'const NO_TAGS: string[] = [];\n\nexport function Tags({ tags = NO_TAGS }: { tags?: string[] }) {\n  return <p>{tags.join(", ")}</p>;\n}\n',
        },
        {
          rule: "react/jsx-no-constructed-context-values",
          file: "packages/probe/context-value.tsx",
          fail: 'import { createContext } from "react";\nimport type { ReactNode } from "react";\n\nconst Theme = createContext({ dark: false });\n\nexport function ThemeProvider({\n  dark,\n  children,\n}: {\n  dark: boolean;\n  children: ReactNode;\n}) {\n  return <Theme.Provider value={{ dark }}>{children}</Theme.Provider>;\n}\n',
          clean:
            'import { createContext, useMemo } from "react";\nimport type { ReactNode } from "react";\n\nconst Theme = createContext({ dark: false });\n\nexport function ThemeProvider({\n  dark,\n  children,\n}: {\n  dark: boolean;\n  children: ReactNode;\n}) {\n  const value = useMemo(() => ({ dark }), [dark]);\n\n  return <Theme.Provider value={value}>{children}</Theme.Provider>;\n}\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces the 5 rules RS-apps-admin CMS/core enabled (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "typescript/no-unsafe-enum-comparison",
          file: "packages/probe/unsafe-enum-comparison.ts",
          typed: true,
          fail: 'enum Status {\n  Open = "open",\n  Closed = "closed",\n}\n\nexport function isOpen(status: Status): boolean {\n  return status === "open";\n}\n',
          clean:
            'enum Status {\n  Open = "open",\n  Closed = "closed",\n}\n\nexport function isOpen(status: Status): boolean {\n  return status === Status.Open;\n}\n',
        },
        {
          rule: "eslint/func-name-matching",
          file: "apps/admin/probe/func-name-matching.ts",
          fail: "export const readValue = function otherName(): number {\n  return 1;\n};\n",
          clean:
            "export const readValue = function readValue(): number {\n  return 1;\n};\n",
        },
        {
          rule: "react/capitalized-calls",
          file: "apps/admin/probe/capitalized-calls.tsx",
          fail: "function Badge() {\n  return <span>ok</span>;\n}\n\nexport function View() {\n  return <div>{Badge()}</div>;\n}\n",
          clean:
            "function Badge() {\n  return <span>ok</span>;\n}\n\nexport function View() {\n  return (\n    <div>\n      <Badge />\n    </div>\n  );\n}\n",
        },
        {
          rule: "unicorn/prefer-import-meta-properties",
          file: "scripts/probe/import-meta-properties.ts",
          fail: 'import { dirname } from "node:path";\nimport { fileURLToPath } from "node:url";\n\nexport const dir = dirname(fileURLToPath(import.meta.url));\n',
          clean: "export const dir = import.meta.dirname;\n",
        },
        {
          rule: "unicorn/prefer-response-static-json",
          file: "apps/admin/probe/response-static-json.ts",
          fail: 'export function ok(): Response {\n  return new Response(JSON.stringify({ ok: true }), {\n    headers: { "content-type": "application/json" },\n  });\n}\n',
          clean:
            "export function ok(): Response {\n  return Response.json({ ok: true });\n}\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);

      const directory = policyFixture();

      directories.push(directory);

      const payloadConfigPath = path.join(
        directory,
        "apps/admin/payload.config.ts",
      );

      mkdirSync(path.dirname(payloadConfigPath), { recursive: true });
      writeFileSync(
        payloadConfigPath,
        'import path from "node:path";\nimport { fileURLToPath } from "node:url";\n\nconst filename = fileURLToPath(import.meta.url);\nexport const dirname = path.dirname(filename);\n',
      );

      const payloadConfigResult = invoke(
        ["--format", "json", "apps/admin/payload.config.ts"],
        directory,
        path.join(directory, "tooling/quality/lint.mts"),
      );

      expect(
        report(payloadConfigResult.stdout, payloadConfigResult.status),
      ).toMatchObject({ status: 0, findings: [] });
    },
    2 * timeout,
  );

  it(
    "enforces query/no-unstable-deps, which RS-packages-database enabled (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "query/no-unstable-deps",
          file: "packages/probe/query-deps.ts",
          fail: 'import { useQuery } from "@tanstack/react-query";\nimport { useCallback } from "react";\n\nfunction loadMember(id: string): Promise<string> {\n  return Promise.resolve(id);\n}\n\nexport function useMemberRefresh(id: string) {\n  const query = useQuery({\n    queryKey: ["member", id],\n    queryFn: () => loadMember(id),\n  });\n\n  return useCallback(async () => {\n    await query.refetch();\n  }, [query]);\n}\n',
          clean:
            'import { useQuery } from "@tanstack/react-query";\nimport { useCallback } from "react";\n\nfunction loadMember(id: string): Promise<string> {\n  return Promise.resolve(id);\n}\n\nexport function useMemberRefresh(id: string) {\n  const { refetch } = useQuery({\n    queryKey: ["member", id],\n    queryFn: () => loadMember(id),\n  });\n\n  return useCallback(async () => {\n    await refetch();\n  }, [refetch]);\n}\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    timeout,
  );

  it(
    "enforces the 3 rules RS-packages-api platform/CMS enabled (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "jsdoc/require-returns-description",
          file: "scripts/probe/require-returns-description.mjs",
          fail: "/**\n * @param {number} value The number to double.\n * @returns {number}\n */\nexport function double(value) {\n  return value * 2;\n}\n",
          clean:
            "/**\n * @param {number} value The number to double.\n * @returns {number} Twice the value.\n */\nexport function double(value) {\n  return value * 2;\n}\n",
        },
        {
          rule: "typescript/strict-void-return",
          file: "packages/api/strict-void-return.ts",
          typed: true,
          fail: "export const tap: () => void = () => 1;\n",
          clean:
            "export const tap: () => void = () => globalThis.clearTimeout(1);\n",
        },
        {
          rule: "typescript/no-duplicate-type-constituents",
          file: "packages/api/duplicate-type-constituents.ts",
          typed: true,
          fail: "export type Label = string | string;\n",
          clean: "export type Label = string;\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces the 2 rules RS-packages-auth enabled across the repository (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "eslint/curly",
          file: "packages/probe/curly.ts",
          fail: "export function pick(flag: boolean): number {\n  if (flag) return 1;\n\n  return 2;\n}\n",
          clean:
            "export function pick(flag: boolean): number {\n  if (flag) {\n    return 1;\n  }\n\n  return 2;\n}\n",
        },
        {
          rule: "typescript/prefer-for-of",
          file: "packages/probe/prefer-for-of.ts",
          fail: "export function total(items: readonly number[]): number {\n  let sum = 0;\n\n  for (let index = 0; index < items.length; index += 1) {\n    sum += items[index];\n  }\n\n  return sum;\n}\n",
          clean:
            "export function total(items: readonly number[]): number {\n  let sum = 0;\n\n  for (const item of items) {\n    sum += item;\n  }\n\n  return sum;\n}\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces typescript/no-explicit-any and eslint/no-unused-vars in root tests (VR-4)",
    () => {
      const directory = policyFixture();

      directories.push(directory);

      const launcher = path.join(directory, "tooling/quality/lint.mts");

      const seeds: readonly Seed[] = [
        {
          rule: "typescript/no-explicit-any",
          file: "tests/support/policy-scope/no-explicit-any.ts",
          fail: "export const value: any = 1;\n",
          clean: "export const value = 1;\n",
        },
        {
          rule: "eslint/no-unused-vars",
          file: "tests/support/policy-scope/no-unused-vars.ts",
          fail: "const unused = 1;\n\nexport const used = 2;\n",
          clean: "export const used = 2;\n",
        },
        {
          rule: "eslint/no-sparse-arrays",
          file: "tests/support/policy-scope/no-sparse-arrays.ts",
          fail: "export const values = [, 1];\n",
          clean: "export const values = [undefined, 1];\n",
        },
      ];

      const run = (mode: "fail" | "clean") => {
        for (const item of seeds) {
          const target = path.join(directory, item.file);

          mkdirSync(path.dirname(target), { recursive: true });
          writeFileSync(target, item[mode]);
        }

        const result = invoke(
          ["--format", "json", ...seeds.map((item) => item.file)],
          directory,
          launcher,
        );

        return report(result.stdout, result.status);
      };

      const failing = run("fail");

      expect(failing.status).toBe(1);
      expect(
        seeds.map((item) =>
          failing.findings
            .filter((entry) => entry.file === item.file)
            .map((entry) => entry.rule),
        ),
      ).toEqual(seeds.map((item) => [item.rule]));

      const passing = run("clean");

      expect(passing).toMatchObject({ status: 0, findings: [] });
    },
    timeout,
  );

  it(
    "enforces the six Vitest rules enabled and the narrowed vitest/prefer-called-with scope in RS-vitest Wave 3 Batch 2 (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "vitest/no-disabled-tests",
          file: "tests/unit/rs-vitest-batch1-no-disabled-tests.test.ts",
          fail: 'import { expect, test } from "vitest";\n\ntest.skip("skips check", () => {\n  expect(1).toBe(1);\n});\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("runs check", () => {\n  expect(1).toBe(1);\n});\n',
        },
        {
          rule: "vitest/no-conditional-tests",
          file: "tests/unit/rs-vitest-batch1-no-conditional-tests.test.ts",
          fail: 'import { expect, test } from "vitest";\n\nconst enabled = true;\n\nif (enabled) {\n  test("runs when enabled", () => {\n    expect(enabled).toBe(true);\n  });\n}\n',
          clean:
            'import { expect, test } from "vitest";\n\nconst enabled = true;\n\ntest.runIf(enabled)("runs when enabled", () => {\n  expect(enabled).toBe(true);\n});\n',
        },
        {
          rule: "vitest/no-duplicate-hooks",
          file: "tests/unit/rs-vitest-batch1-no-duplicate-hooks.test.ts",
          fail: 'import { beforeEach, describe, expect, it } from "vitest";\n\ndescribe("suite", () => {\n  let count = 0;\n\n  beforeEach(() => {\n    count = 1;\n  });\n\n  beforeEach(() => {\n    count += 1;\n  });\n\n  it("tracks count", () => {\n    expect(count).toBe(2);\n  });\n});\n',
          clean:
            'import { beforeEach, describe, expect, it } from "vitest";\n\ndescribe("suite", () => {\n  let count = 0;\n\n  beforeEach(() => {\n    count = 2;\n  });\n\n  it("tracks count", () => {\n    expect(count).toBe(2);\n  });\n});\n',
        },
        {
          rule: "vitest/prefer-equality-matcher",
          file: "tests/unit/rs-vitest-batch1-prefer-equality-matcher.test.ts",
          fail: 'import { expect, test } from "vitest";\n\ntest("compares values", () => {\n  const value = 2;\n\n  expect(value === 2).toBe(true);\n});\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("compares values", () => {\n  const value = 2;\n\n  expect(value).toBe(2);\n});\n',
        },
        {
          rule: "vitest/prefer-hooks-on-top",
          file: "tests/unit/rs-vitest-batch1-prefer-hooks-on-top.test.ts",
          fail: 'import { beforeEach, describe, expect, it } from "vitest";\n\ndescribe("suite", () => {\n  let value = 0;\n\n  it("reads value", () => {\n    expect(value).toBe(1);\n  });\n\n  beforeEach(() => {\n    value = 1;\n  });\n});\n',
          clean:
            'import { beforeEach, describe, expect, it } from "vitest";\n\ndescribe("suite", () => {\n  let value = 0;\n\n  beforeEach(() => {\n    value = 1;\n  });\n\n  it("reads value", () => {\n    expect(value).toBe(1);\n  });\n});\n',
        },
        {
          rule: "vitest/prefer-mock-return-shorthand",
          file: "tests/unit/rs-vitest-batch1-prefer-mock-return-shorthand.test.ts",
          fail: 'import { expect, test, vi } from "vitest";\n\ntest("stubs return value", () => {\n  const fn = vi.fn().mockImplementation(() => 42);\n\n  expect(fn()).toBe(42);\n});\n',
          clean:
            'import { expect, test, vi } from "vitest";\n\ntest("stubs return value", () => {\n  const fn = vi.fn().mockReturnValue(42);\n\n  expect(fn()).toBe(42);\n});\n',
        },
        {
          rule: "vitest/prefer-called-with",
          file: "packages/api/tests/unit/rs-vitest-batch1-prefer-called-with.test.ts",
          fail: 'import { expect, test, vi } from "vitest";\n\ntest("checks call args outside tests workspace", () => {\n  const fn = vi.fn();\n\n  fn("ok");\n  expect(fn).toHaveBeenCalled();\n});\n',
          clean:
            'import { expect, test, vi } from "vitest";\n\ntest("checks call args outside tests workspace", () => {\n  const fn = vi.fn();\n\n  fn("ok");\n  expect(fn).toHaveBeenCalledWith("ok");\n});\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces the scoped Playwright rules including returned test values (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "playwright/no-test-return-statement",
          file: "tests/e2e/returned-value.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => { return expect(1).toBe(1); });\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => { expect(1).toBe(1); });\n',
        },
        {
          rule: "playwright/prefer-native-locators",
          file: "tests/e2e/native-locators.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks value", async ({ page }) => {\n  await expect(page.locator(\'[role="dialog"]\')).toBeVisible();\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks value", async ({ page }) => {\n  await expect(page.getByRole("dialog")).toBeVisible();\n});\n',
        },
        {
          rule: "playwright/prefer-to-contain",
          file: "tests/e2e/to-contain.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => {\n  const names = ["Anna"];\n\n  expect(names.includes("Anna")).toBe(true);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => {\n  const names = ["Anna"];\n\n  expect(names).toContain("Anna");\n});\n',
        },
        {
          rule: "playwright/prefer-equality-matcher",
          file: "tests/e2e/equality-matcher.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => {\n  const name = "Anna";\n\n  expect(name === "Anna").toBe(true);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => {\n  const name = "Anna";\n\n  expect(name).toBe("Anna");\n});\n',
        },
        {
          rule: "playwright/prefer-to-be",
          file: "tests/e2e/to-be.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => {\n  const name: string | undefined = [].at(0);\n\n  expect(name).toBe(undefined);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => {\n  const name: string | undefined = [].at(0);\n\n  expect(name).toBeUndefined();\n});\n',
        },
        {
          rule: "playwright/require-annotation-reason",
          file: "tests/e2e/annotation-reason.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks value", ({ isMobile }) => {\n  test.skip(!isMobile);\n  expect(isMobile).toBe(true);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks value", ({ isMobile }) => {\n  test.skip(!isMobile, "Only a phone shows the drawer.");\n  expect(isMobile).toBe(true);\n});\n',
        },
        {
          rule: "playwright/require-to-pass-timeout",
          file: "tests/e2e/to-pass-timeout.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks value", async ({ page }) => {\n  await expect(async () => {\n    await expect(page.getByRole("main")).toBeVisible();\n  }).toPass();\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks value", async ({ page }) => {\n  await expect(async () => {\n    await expect(page.getByRole("main")).toBeVisible();\n  }).toPass({ timeout: 5000 });\n});\n',
        },
        {
          rule: "playwright/require-to-throw-message",
          file: "tests/e2e/to-throw-message.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => {\n  expect(() => JSON.parse("{")).toThrow();\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks value", () => {\n  expect(() => JSON.parse("{")).toThrow(SyntaxError);\n});\n',
        },
        {
          rule: "playwright/consistent-spacing-between-blocks",
          file: "tests/e2e/rs-playwright-spacing.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("first", () => {\n  expect(1).toBe(1);\n});\ntest("second", () => {\n  expect(2).toBe(2);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("first", () => {\n  expect(1).toBe(1);\n});\n\ntest("second", () => {\n  expect(2).toBe(2);\n});\n',
        },
        {
          rule: "playwright/expect-expect",
          file: "tests/e2e/rs-playwright-expect-expect.spec.ts",
          fail: 'import { test } from "@playwright/test";\n\ntest("loads home", async ({ page }) => {\n  await page.goto("/");\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("loads home", async ({ page }) => {\n  await page.goto("/");\n  await expect(page.getByRole("main")).toBeVisible();\n});\n',
        },
        {
          rule: "playwright/missing-playwright-await",
          file: "tests/e2e/rs-playwright-missing-await.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks heading", async ({ page }) => {\n  expect(page.getByRole("heading")).toBeVisible();\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks heading", async ({ page }) => {\n  await expect(page.getByRole("heading")).toBeVisible();\n});\n',
        },
        {
          rule: "playwright/no-conditional-expect",
          file: "tests/e2e/rs-playwright-no-conditional-expect.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("checks conditionally", () => {\n  const ok = true;\n\n  if (ok) {\n    expect(ok).toBe(true);\n  }\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("checks unconditionally", () => {\n  const ok = true;\n\n  expect(ok).toBe(true);\n});\n',
        },
        {
          rule: "playwright/no-conditional-in-test",
          file: "tests/e2e/rs-playwright-no-conditional-in-test.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("branches inside test", async ({ page }) => {\n  const target = page.getByRole("button");\n\n  if (await target.isVisible()) {\n    await target.click();\n  }\n\n  await expect(target).toBeEnabled();\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("clicks without branching", async ({ page }) => {\n  const target = page.getByRole("button");\n\n  await target.click();\n  await expect(target).toBeEnabled();\n});\n',
        },
        {
          rule: "playwright/no-useless-not",
          file: "tests/e2e/rs-playwright-no-useless-not.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("hides dialog", async ({ page }) => {\n  await expect(page.getByRole("dialog")).not.toBeVisible();\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("hides dialog", async ({ page }) => {\n  await expect(page.getByRole("dialog")).toBeHidden();\n});\n',
        },
        {
          rule: "playwright/no-wait-for-selector",
          file: "tests/e2e/rs-playwright-no-wait-for-selector.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("waits for main", async ({ page }) => {\n  await page.waitForSelector("main");\n  await expect(page.locator("main")).toBeVisible();\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("waits for main", async ({ page }) => {\n  await expect(page.locator("main")).toBeVisible();\n});\n',
        },
        {
          rule: "playwright/prefer-hooks-in-order",
          file: "tests/e2e/rs-playwright-hooks-order.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest.describe("ordered hooks", () => {\n  let runs = 0;\n\n  test.afterAll(() => {\n    runs = 0;\n  });\n\n  test.beforeEach(() => {\n    runs += 1;\n  });\n\n  test("runs", () => {\n    expect(runs).toBe(1);\n  });\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest.describe("ordered hooks", () => {\n  let runs = 0;\n\n  test.beforeEach(() => {\n    runs += 1;\n  });\n\n  test.afterAll(() => {\n    runs = 0;\n  });\n\n  test("runs", () => {\n    expect(runs).toBe(1);\n  });\n});\n',
        },
        {
          rule: "playwright/prefer-locator",
          file: "tests/e2e/rs-playwright-prefer-locator.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("fills email", async ({ page }) => {\n  await page.fill("#email", "a@example.com");\n  await expect(page.locator("#email")).toHaveValue("a@example.com");\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("fills email", async ({ page }) => {\n  await page.locator("#email").fill("a@example.com");\n  await expect(page.locator("#email")).toHaveValue("a@example.com");\n});\n',
        },
        {
          rule: "playwright/prefer-to-have-count",
          file: "tests/e2e/rs-playwright-prefer-to-have-count.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("counts rows", async ({ page }) => {\n  expect(await page.getByRole("row").count()).toBe(2);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("counts rows", async ({ page }) => {\n  await expect(page.getByRole("row")).toHaveCount(2);\n});\n',
        },
        {
          rule: "playwright/prefer-web-first-assertions",
          file: "tests/e2e/rs-playwright-prefer-web-first.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("reads visibility", async ({ page }) => {\n  expect(await page.getByRole("heading").isVisible()).toBe(true);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("reads visibility", async ({ page }) => {\n  await expect(page.getByRole("heading")).toBeVisible();\n});\n',
        },
        {
          rule: "playwright/valid-describe-callback",
          file: "tests/e2e/rs-playwright-valid-describe.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest.describe("async suite", async () => {\n  test("runs", () => {\n    expect(1).toBe(1);\n  });\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest.describe("sync suite", () => {\n  test("runs", () => {\n    expect(1).toBe(1);\n  });\n});\n',
        },
        {
          rule: "playwright/valid-expect",
          file: "tests/e2e/rs-playwright-valid-expect.spec.ts",
          fail: 'import { expect, test } from "@playwright/test";\n\ntest("uses matcher", () => {\n  expect(1);\n});\n',
          clean:
            'import { expect, test } from "@playwright/test";\n\ntest("uses matcher", () => {\n  expect(1).toBe(1);\n});\n',
        },
        {
          rule: "eslint/no-empty-pattern",
          file: "tests/e2e/rs-playwright-no-empty-pattern.ts",
          fail: "export function read({}: { id: string }): number {\n  return 1;\n}\n",
          clean:
            "export function read(input: { id: string }): string {\n  return input.id;\n}\n",
        },
        {
          rule: "eslint/prefer-regex-literals",
          file: "tests/e2e/rs-playwright-prefer-regex-literals.ts",
          fail: 'export const pattern = new RegExp("abc");\n',
          clean: "export const pattern = /abc/;\n",
        },
        {
          rule: "unicorn/prefer-add-event-listener",
          file: "tests/e2e/rs-playwright-prefer-add-event-listener.ts",
          fail: "export function bind(el: HTMLElement, handler: () => void): void {\n  el.onclick = handler;\n}\n",
          clean:
            'export function bind(el: HTMLElement, handler: () => void): void {\n  el.addEventListener("click", handler);\n}\n',
        },
        {
          rule: "unicorn/prefer-dom-node-text-content",
          file: "tests/e2e/rs-playwright-prefer-dom-node-text-content.ts",
          fail: "export function label(el: HTMLElement): string {\n  return el.innerText;\n}\n",
          clean:
            'export function label(el: HTMLElement): string {\n  return el.textContent ?? "";\n}\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "requires the Vitest test binding and promise matchers in central tests (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "vitest/consistent-test-it",
          file: "tests/unit/consistent-test-it.test.ts",
          fail: 'import { expect, it } from "vitest";\n\nit("reads", () => { expect(1).toBe(1); });\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("reads", () => { expect(1).toBe(1); });\n',
        },
        {
          rule: "vitest/prefer-expect-resolves",
          file: "tests/unit/prefer-expect-resolves.test.ts",
          fail: 'import { expect, test } from "vitest";\n\ntest("reads", async () => { expect(await Promise.resolve(1)).toBe(1); });\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("reads", async () => { await expect(Promise.resolve(1)).resolves.toBe(1); });\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    timeout,
  );

  it(
    "checks callbacks, promise executors, pg imports and Vitest environments in central tests (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "typescript/strict-void-return",
          file: "tests/unit/callbacks.ts",
          typed: true,
          fail: "const values: number[] = [];\nexport const onValue: (value: number) => void = (value) => values.push(value);\n",
          clean:
            "const values: number[] = [];\nexport const onValue: (value: number) => void = (value) => { values.push(value); };\n",
        },
        {
          rule: "eslint/no-promise-executor-return",
          file: "tests/unit/executor.ts",
          fail: "export const result = new Promise<number>((resolve) => resolve(1));\n",
          clean:
            "export const result = new Promise<number>((resolve) => { resolve(1); });\n",
        },
        {
          rule: "import/no-named-as-default-member",
          file: "tests/unit/postgres.ts",
          fail: 'import pg from "pg";\n\nexport const client = new pg.Client();\n',
          clean:
            'import { Client } from "pg";\n\nexport const client = new Client();\n',
        },
        {
          rule: "jsdoc/check-tag-names",
          file: "tests/unit/environment.test.ts",
          fail: '/** @vitest-environment jsdom */\nimport { expect, test } from "vitest";\n\ntest("document", () => { expect(document.body).toBeDefined(); });\n',
          clean:
            '// @vitest-environment jsdom\nimport { expect, test } from "vitest";\n\ntest("document", () => { expect(document.body).toBeDefined(); });\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces the rules cleared by the API test repairs (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "import/first",
          file: "packages/api/tests/unit/import-first.ts",
          fail: 'const folder = "unit";\nimport path from "node:path";\n\nexport const root = path.join("tests", folder);\n',
          clean:
            'import path from "node:path";\n\nconst folder = "unit";\n\nexport const root = path.join("tests", folder);\n',
        },
        {
          rule: "typescript/no-unsafe-call",
          file: "packages/api/unsafe-call.ts",
          fail: "export function read(text: string) { return JSON.parse(text)(); }\n",
          clean:
            "export function read(load: () => string) { return load(); }\n",
          typed: true,
        },
        {
          rule: "vitest/consistent-test-it",
          file: "packages/api/tests/unit/consistent-test-it.test.ts",
          fail: 'import { expect, it } from "vitest";\n\nit("reads", () => { expect(1).toBe(1); });\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("reads", () => { expect(1).toBe(1); });\n',
        },
        {
          rule: "vitest/expect-expect",
          file: "packages/api/tests/unit/expect-expect.test.ts",
          fail: 'import { test } from "vitest";\n\ntest("reads", () => { Math.round(3.2); });\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("reads", () => { expect(Math.round(3.2)).toBe(3); });\n',
        },
        {
          rule: "vitest/no-conditional-expect",
          file: "packages/api/tests/unit/no-conditional-expect.test.ts",
          fail: 'import { expect, test } from "vitest";\n\ntest("reads", () => { if (process.env.CI) { expect(1).toBe(1); } });\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("reads", () => { expect(1).toBe(1); });\n',
        },
        {
          rule: "vitest/require-to-throw-message",
          file: "packages/api/tests/unit/require-to-throw-message.test.ts",
          fail: 'import { expect, test } from "vitest";\n\ntest("rejects", () => { expect(() => JSON.parse("{")).toThrow(); });\n',
          clean:
            'import { expect, test } from "vitest";\n\ntest("rejects", () => { expect(() => JSON.parse("{")).toThrow(SyntaxError); });\n',
        },
        {
          rule: "unicorn/no-useless-fallback-in-spread",
          file: "packages/api/no-useless-fallback-in-spread.ts",
          fail: "type Item = { id: string };\n\nexport function copy(input?: Item) {\n  return { ...(input || {}) };\n}\n",
          clean:
            "type Item = { id: string };\n\nexport function copy(input?: Item) {\n  return { ...input };\n}\n",
        },
        {
          rule: "vitest/prefer-called-once",
          file: "packages/api/tests/unit/rs-api-prefer-called-once.test.ts",
          fail: 'import { expect, test, vi } from "vitest";\n\ntest("calls once", () => {\n  const spy = vi.fn();\n  spy();\n  expect(spy).toHaveBeenCalledTimes(1);\n});\n',
          clean:
            'import { expect, test, vi } from "vitest";\n\ntest("calls once", () => {\n  const spy = vi.fn();\n  spy();\n  expect(spy).toHaveBeenCalledOnce();\n});\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    timeout,
  );

  it(
    "enforces jsx-a11y/no-redundant-roles, which RS-apps-admin enabled (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "jsx-a11y/no-redundant-roles",
          file: "packages/probe/redundant-role.tsx",
          fail: 'export function Modules() {\n  return (\n    <ul role="list" aria-label="Modules">\n      <li>Care</li>\n    </ul>\n  );\n}\n',
          clean:
            'export function Modules() {\n  return (\n    <ul aria-label="Modules">\n      <li>Care</li>\n    </ul>\n  );\n}\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    timeout,
  );

  it(
    "enforces the 2 rules RS-api-admin-ops enabled (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "eslint/logical-assignment-operators",
          file: "packages/api/rs-api-admin-ops-logical-assignment.ts",
          fail: 'export function fallback(initial: string | undefined): string {\n  let value = initial;\n\n  value = value ?? "default";\n\n  return value;\n}\n',
          clean:
            'export function fallback(initial: string | undefined): string {\n  let value = initial;\n\n  value ??= "default";\n\n  return value;\n}\n',
        },
        {
          rule: "eslint/no-new",
          file: "packages/probe/rs-api-admin-ops-no-new.ts",
          fail: 'export function checkTimeZone(timeZone: string): void {\n  new Intl.DateTimeFormat("en-US", { timeZone });\n}\n',
          clean:
            'export function checkTimeZone(timeZone: string): string {\n  return Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions()\n    .timeZone;\n}\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces oxc/no-accumulating-spread enabled by RS-packages-api eve (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "oxc/no-accumulating-spread",
          file: "packages/probe/no-accumulating-spread.ts",
          fail: "export function collect(items: readonly string[]): string[] {\n  let result: string[] = [];\n\n  for (const item of items) {\n    result = [...result, item];\n  }\n\n  return result;\n}\n",
          clean:
            "export function collect(items: readonly string[]): string[] {\n  const result: string[] = [];\n\n  for (const item of items) {\n    result.push(item);\n  }\n\n  return result;\n}\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    timeout,
  );

  it(
    "runs the released admin rules in the Admin workspace (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "anti-slop/no-chained-type-assertions",
          file: "apps/admin/anti-slop-no-chained-type-assertions.ts",
          fail: "export function price(amount: number) { return amount as unknown as string; }\n",
          clean:
            "export function price(amount: number) { return amount.toString(); }\n",
        },
        {
          rule: "anti-slop/no-runtime-typeof",
          file: "apps/admin/anti-slop-no-runtime-typeof.ts",
          fail: "export function label(active: boolean) { return typeof active; }\n",
          clean:
            "export function label(active: boolean) { return active ? 'Active' : 'Inactive'; }\n",
        },
        {
          rule: "anti-slop/no-unknown-returns",
          file: "apps/admin/anti-slop-no-unknown-returns.ts",
          fail: "export function fiscalYear(): unknown { return 2026; }\n",
          clean: "export function fiscalYear(): number { return 2026; }\n",
        },
        {
          rule: "eslint/no-shadow",
          file: "apps/admin/eslint-no-shadow.ts",
          fail: "const level = 2; export function adjust(level: number) { return level + 1; } export { level };\n",
          clean:
            "export const level = 2;\n\nexport function adjust(input: number) { return input + level; }\n",
        },
        {
          rule: "typescript/no-base-to-string",
          file: "apps/admin/typescript-no-base-to-string.ts",
          typed: true,
          fail: "export function badge(input: { id: string }) { return String(input); }\n",
          clean:
            "export function badge(input: { id: string }) { return input.id; }\n",
        },
        {
          rule: "typescript/no-deprecated",
          file: "apps/admin/typescript-no-deprecated.ts",
          typed: true,
          fail: "/** @deprecated Use the record ID. */\nconst oldId = 'id';\nexport const id = oldId;\n",
          clean: "export const id = 'id';\n",
        },
        {
          rule: "typescript/no-unnecessary-type-assertion",
          file: "apps/admin/typescript-no-unnecessary-type-assertion.ts",
          typed: true,
          fail: "export function amount(value: number) { return value as number; }\n",
          clean: "export function amount(value: number) { return value; }\n",
        },
        {
          rule: "typescript/no-unsafe-argument",
          file: "apps/admin/typescript-no-unsafe-argument.ts",
          typed: true,
          fail: "export function read(text: string) { return Math.round(JSON.parse(text)); }\n",
          clean:
            "export function read(text: string) { return Math.round(Number(text)); }\n",
        },
        {
          rule: "typescript/no-unsafe-assignment",
          file: "apps/admin/typescript-no-unsafe-assignment.ts",
          typed: true,
          fail: "export function read(text: string) { const result = JSON.parse(text); return result; }\n",
          clean:
            "export function read(text: string) { const result = Number(text);\n\n  return result; }\n",
        },
        {
          rule: "typescript/no-unsafe-member-access",
          file: "apps/admin/typescript-no-unsafe-member-access.ts",
          typed: true,
          fail: "export function read(text: string) { return JSON.parse(text).label; }\n",
          clean:
            "export function read(value: { label: string }) { return value.label; }\n",
        },
        {
          rule: "typescript/unbound-method",
          file: "apps/admin/typescript-unbound-method.ts",
          typed: true,
          fail: "export function nameOf(input: { name(): string }) { return input.name; }\n",
          clean:
            "export function nameOf(input: { name: () => string }) { return () => input.name(); }\n",
        },
        {
          rule: "unicorn/prefer-dom-node-remove",
          file: "apps/admin/unicorn-prefer-dom-node-remove.ts",
          fail: "export function clear(parent: Element, child: Element) { parent.removeChild(child); }\n",
          clean: "export function clear(child: Element) { child.remove(); }\n",
        },
        {
          rule: "unicorn/prefer-query-selector",
          file: "apps/admin/unicorn-prefer-query-selector.ts",
          fail: "export function find() { return document.getElementById('target'); }\n",
          clean:
            "export function find() { return document.querySelector('#target'); }\n",
        },
        {
          rule: "unicorn/prefer-spread",
          file: "apps/admin/unicorn-prefer-spread.ts",
          fail: "export function names(values: string[]) { return values.concat('last'); }\n",
          clean:
            "export function names(values: string[]) { return [...values, 'last']; }\n",
        },
        {
          rule: "typescript/no-unsafe-call",
          file: "apps/admin/typescript-no-unsafe-call.ts",
          typed: true,
          fail: "export function read(text: string) { return JSON.parse(text)(); }\n",
          clean:
            "export function read(load: () => string) { return load(); }\n",
        },
        {
          rule: "unicorn/no-useless-undefined",
          file: "apps/admin/unicorn-no-useless-undefined.ts",
          fail: "export function reset(clear: () => void) {\n  clear();\n\n  return undefined;\n}\n",
          clean: "export function reset(clear: () => void) {\n  clear();\n}\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "checks import order and distinguishes literal template fixtures (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "import/first",
          file: "tests/unit/import-first.ts",
          fail: 'const folder = "unit";\nimport path from "node:path";\n\nexport const root = path.join("tests", folder);\n',
          clean:
            'import path from "node:path";\n\nconst folder = "unit";\n\nexport const root = path.join("tests", folder);\n',
        },
        {
          rule: "eslint/no-template-curly-in-string",
          file: "tests/support/policy-scope/no-template-curly-in-string.ts",
          fail: `export const greeting = "Hello \${name}";\n`,
          clean: `export const greeting = (name: string) => \`Hello \${name}\`;\n`,
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    timeout,
  );

  it(
    "checks Admin input narrowing, keyboard controls and effect dependencies (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "typescript/no-unsafe-type-assertion",
          file: "apps/admin/grant-identity.ts",
          typed: true,
          fail: "export function readAction(value: string | null) { return value as string; }\n",
          clean:
            "export function readAction(value: string | null) { return value?.trim(); }\n",
        },
        {
          rule: "jsx-a11y/no-noninteractive-element-interactions",
          file: "apps/admin/list-actions.tsx",
          fail: "export function Actions({ move }: { move: () => void }) { return <ul onKeyDown={move}><li>Next</li></ul>; }\n",
          clean:
            'export function Actions({ move }: { move: () => void }) { return <ul><li><button type="button" onClick={move}>Next</button></li></ul>; }\n',
        },
        {
          rule: "jsx-a11y/no-noninteractive-tabindex",
          file: "apps/admin/preview.tsx",
          fail: "export function Preview() { return <span tabIndex={0}>Preview</span>; }\n",
          clean: "export function Preview() { return <span>Preview</span>; }\n",
        },
        {
          rule: "jsx-a11y/no-noninteractive-element-interactions",
          file: "tests/unit/list-actions.test.tsx",
          fail: "export function Actions({ move }: { move: () => void }) { return <ul onKeyDown={move}><li>Next</li></ul>; }\n",
          clean:
            'export function Actions({ move }: { move: () => void }) { return <ul><li><button type="button" onClick={move}>Next</button></li></ul>; }\n',
        },
        {
          rule: "jsx-a11y/no-noninteractive-tabindex",
          file: "tests/unit/preview.test.tsx",
          fail: "export function Preview() { return <span tabIndex={0}>Preview</span>; }\n",
          clean: "export function Preview() { return <span>Preview</span>; }\n",
        },
        {
          rule: "react/exhaustive-effect-dependencies",
          file: "packages/ui/measure.tsx",
          fail: 'import { useEffect } from "react";\n\nexport function useMeasure(key: string, measure: () => void) {\n  useEffect(() => { measure(); }, [key, measure]);\n}\n',
          clean:
            'import { useEffect } from "react";\n\nexport function useMeasure(key: string, measure: (key: string) => void) {\n  useEffect(() => { measure(key); }, [key, measure]);\n}\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "lets a focusable window splitter keep its tab stop while other non-interactive tab stops fail (Decision 6.21)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "jsx-a11y/no-noninteractive-tabindex",
          file: "packages/ui/resize-handle.tsx",
          fail: "export function ResizeHandle() { return <span tabIndex={0}>Resize</span>; }\n",
          clean:
            'export function ResizeHandle({ width }: { width: number }) { return <div role="separator" aria-label="Resize column" aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={width} tabIndex={0} />; }\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    timeout,
  );

  it(
    "checks sign-out, capability inputs and the backfill yield (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "eslint/no-alert",
          file: "packages/auth/notify.ts",
          fail: "export function notify(text: string) { window.alert(text); }\n",
          clean:
            "export function notify(text: string, show: (value: string) => void) { show(text); }\n",
        },
        {
          rule: "typescript/no-unsafe-type-assertion",
          file: "packages/auth/grant.ts",
          typed: true,
          fail: "export function grant(input: string | null) { return input as string; }\n",
          clean:
            "export function grant(input: string | null) { return input?.trim(); }\n",
        },
        {
          rule: "eslint/no-promise-executor-return",
          file: "scripts/db/yield.mjs",
          fail: "export function pause() { return new Promise((resolve) => setImmediate(resolve)); }\n",
          clean:
            "export function pause() { return new Promise((resolve) => { setImmediate(resolve); }); }\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "checks each retired UI and library policy in its workspace (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "typescript/no-unsafe-type-assertion",
          file: "packages/ui/design.ts",
          typed: true,
          fail: "export function design(input: string | null) { return input as string; }\n",
          clean:
            "export function design(input: string | null) { return input ?? ''; }\n",
        },
        {
          rule: "react/incompatible-library",
          file: "packages/ui/virtual-rows.ts",
          fail: 'import { useVirtualizer } from "@tanstack/react-virtual";\n\nexport function useRows() {\n  const rows = useVirtualizer({ count: 1, estimateSize: () => 40, getScrollElement: () => null });\n\n  return rows.getTotalSize();\n}\n',
          clean:
            "export function totalHeight(count: number, height: number) { return count * height; }\n",
        },
        {
          rule: "anti-slop/no-unknown-parameters",
          file: "packages/lib/display-label.ts",
          fail: "export function display(value: unknown) { return String(value); }\n",
          clean:
            "export function display(value: string) { return value.trim(); }\n",
        },
        {
          rule: "anti-slop/no-unknown-parameters",
          file: "packages/ui/display-label.ts",
          fail: "export function display(value: unknown) { return String(value); }\n",
          clean:
            "export function display(value: string) { return value.trim(); }\n",
        },
        {
          rule: "typescript/no-unsafe-type-assertion",
          file: "packages/lib/network-result.ts",
          typed: true,
          fail: "export function read(value: string | null) { return value as string; }\n",
          clean:
            "export function read(value: string | null) { return value ?? ''; }\n",
        },
        {
          rule: "anti-slop/no-chained-type-assertions",
          file: "packages/ui/label-conversion.ts",
          fail: "export function price(amount: number) { return amount as unknown as string; }\n",
          clean:
            "export function price(amount: number) { return amount.toFixed(2); }\n",
        },
        {
          rule: "anti-slop/no-unsafe-dictionary-type",
          file: "packages/ui/labels.ts",
          fail: "export type Labels = Record<string, unknown>;\n",
          clean: "export type Labels = Record<string, string>;\n",
        },
        {
          rule: "react/no-react-children",
          file: "packages/ui/react-children.tsx",
          fail: 'import { Children } from "react";\nimport type { ReactNode } from "react";\n\nexport function Count({ children }: { children: ReactNode }) {\n  return <span>{Children.count(children)}</span>;\n}\n',
          clean:
            'import type { ReactNode } from "react";\n\nexport function Count({ items }: { items: readonly ReactNode[] }) {\n  return <span>{items.length}</span>;\n}\n',
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    timeout,
  );

  it(
    "enforces the 161 rules restored in root tests (VR-4)",
    () => {
      expect(new Set(testRules.map(({ rule }) => rule)).size).toBe(161);
      expect(seedMisses(testRules)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "enforces all 84 rules restored outside the root test tree (VR-4)",
    () => {
      expect(new Set(workspaceRules.map(({ rule }) => rule)).size).toBe(84);
      expect(seedMisses(workspaceRules)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "checks API input, ordering and test policies at their source and test paths (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "unicorn/no-useless-switch-case",
          file: "packages/api/describe-status.ts",
          fail: 'export function describeStatus(status: string) {\n  switch (status) {\n    case "done": {\n      return "Done";\n    }\n\n    case "queued":\n    default: {\n      return "Pending";\n    }\n  }\n}\n',
          clean:
            'export function describeStatus(status: string) {\n  switch (status) {\n    case "done": {\n      return "Done";\n    }\n\n    default: {\n      return "Pending";\n    }\n  }\n}\n',
        },
        {
          rule: "anti-slop/no-chained-type-assertions",
          file: "packages/api/label-conversion.ts",
          fail: "export function label(amount: number) { return amount as unknown as string; }\n",
          clean:
            "export function label(amount: number) { return amount.toString(); }\n",
        },
        {
          rule: "anti-slop/no-conditional-empty-object-spread",
          file: "packages/api/selection.ts",
          fail: "export function select(active: boolean) { return { ...(active ? { active } : {}) }; }\n",
          clean:
            "export function select(active: boolean) { return active ? { active } : {}; }\n",
        },
        {
          rule: "anti-slop/no-known-value-widening",
          file: "packages/api/response.ts",
          fail: "export const reply: unknown = { ok: true };\n",
          clean: "export const reply = { ok: true };\n",
        },
        {
          rule: "anti-slop/no-module-mocking",
          file: "packages/api/tests/unit/adapter.test.ts",
          fail: "import { vi } from 'vitest';\n\nvi.mock('./adapter');\n",
          clean:
            "import { expect, test } from 'vitest';\n\ntest('normalizes a code', () => { expect('yes'.toUpperCase()).toBe('YES'); });\n",
        },
        {
          rule: "anti-slop/no-runtime-typeof",
          file: "packages/api/label-type.ts",
          fail: "export function label(active: boolean) { return typeof active; }\n",
          clean:
            "export function label(active: boolean) { return active ? 'Active' : 'Inactive'; }\n",
        },
        {
          rule: "anti-slop/no-shape-in-symbol-names",
          file: "packages/api/receipt.ts",
          fail: "export const receiptShape = 4;\n",
          clean: "export const receiptCount = 4;\n",
        },
        {
          rule: "anti-slop/no-unknown-parameters",
          file: "packages/api/label-input.ts",
          fail: "export function label(text: unknown) { return String(text); }\n",
          clean:
            "export function label(text: string) { return text.trim(); }\n",
        },
        {
          rule: "anti-slop/no-unknown-returns",
          file: "packages/api/fiscal-year.ts",
          fail: "export function fiscalYear(): unknown { return 2026; }\n",
          clean: "export function fiscalYear(): number { return 2026; }\n",
        },
        {
          rule: "anti-slop/no-unsafe-dictionary-type",
          file: "packages/api/labels.ts",
          fail: "export type Labels = Record<string, unknown>;\n",
          clean: "export type Labels = Record<string, string>;\n",
        },
        {
          rule: "eslint/no-eq-null",
          file: "packages/api/missing.ts",
          fail: "export function missing(value: string | null) { return value == null; }\n",
          clean:
            "export function missing(value: string | null) { return value === null; }\n",
        },
        {
          rule: "eslint/no-nested-ternary",
          file: "packages/api/priority.ts",
          fail: "export function priority(a: boolean, b: boolean) { return a ? 1 : b ? 2 : 3; }\n",
          clean:
            "export function priority(a: boolean, b: boolean) {\n  if (a) { return 1; }\n\n  return b ? 2 : 3;\n}\n",
        },
        {
          rule: "eslint/no-shadow",
          file: "packages/api/level.ts",
          fail: "const level = 2; export function adjust(level: number) { return level + 1; } export { level };\n",
          clean:
            "export const level = 2;\n\nexport function adjust(input: number) { return input + level; }\n",
        },
        {
          rule: "eslint/no-use-before-define",
          file: "packages/api/order.ts",
          fail: "export const first = last;\nexport const last = 2;\n",
          clean: "export const last = 2;\nexport const first = last;\n",
        },
        {
          rule: "import/no-cycle",
          file: "packages/api/cycle-a.ts",
          fail: "export { right } from './cycle-b';\n\nexport const left = 1;\n",
          clean: "export const left = 1;\n",
        },
        {
          rule: "import/no-cycle",
          file: "packages/api/cycle-b.ts",
          fail: "export { left } from './cycle-a';\n\nexport const right = 2;\n",
          clean:
            "export { left } from './cycle-a';\n\nexport const right = 2;\n",
        },
        {
          rule: "typescript/method-signature-style",
          file: "packages/api/save.ts",
          fail: "export interface Store { save(): void; }\n",
          clean: "export interface Store { save: () => void; }\n",
        },
        {
          rule: "typescript/no-non-null-assertion",
          file: "packages/api/first.ts",
          fail: "export function first(text: string | null) { return text!.trim(); }\n",
          clean:
            "export function first(text: string | null) { return text?.trim(); }\n",
        },
        {
          rule: "typescript/no-unnecessary-type-assertion",
          file: "packages/api/count.ts",
          fail: "export function count(value: number) { return value as number; }\n",
          clean: "export function count(value: number) { return value; }\n",
          typed: true,
        },
        {
          rule: "typescript/no-unsafe-type-assertion",
          file: "packages/api/title.ts",
          fail: "export function title(text: string | null) { return text as string; }\n",
          clean:
            "export function title(text: string | null) { return text ?? ''; }\n",
          typed: true,
        },
        {
          rule: "typescript/return-await",
          file: "packages/api/fetch-status.ts",
          fail: "export async function status(value: Promise<string>) { return value; }\n",
          clean:
            "export async function status(value: Promise<string>) { return await value; }\n",
          typed: true,
        },
        {
          rule: "typescript/strict-boolean-expressions",
          file: "packages/api/exists.ts",
          fail: "export function supplied(value: number | null) { return value ? 1 : 0; }\n",
          clean:
            "export function supplied(value: number | null) { return value !== null && value !== 0 && !Number.isNaN(value) ? 1 : 0; }\n",
          typed: true,
        },
        {
          rule: "unicorn/prefer-spread",
          file: "packages/api/names.ts",
          fail: "export function names(values: string[]) { return values.concat('last'); }\n",
          clean:
            "export function names(values: string[]) { return [...values, 'last']; }\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "checks each retired API policy in its workspace (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "eslint/preserve-caught-error",
          file: "packages/api/rethrow.ts",
          fail: 'export function run(work: () => void) { try { work(); } catch (error) { throw new Error("The work failed"); } }\n',
          clean:
            'export function run(work: () => void) { try { work(); } catch (error) { throw new Error("The work failed", { cause: error }); } }\n',
        },
        {
          rule: "unicorn/no-useless-undefined",
          file: "packages/api/finish.ts",
          fail: "export function finish(): void { return undefined; }\n",
          clean:
            'export function finish(log: (text: string) => void): void { log("done"); }\n',
        },
        {
          rule: "typescript/no-base-to-string",
          file: "packages/api/label.ts",
          typed: true,
          fail: "export function label(input: { id: number }) { return input.toString(); }\n",
          clean:
            "export function label(input: { id: number }) { return input.id.toFixed(0); }\n",
        },
        {
          rule: "typescript/no-deprecated",
          file: "packages/api/tail.ts",
          typed: true,
          fail: "export function tail(text: string) { return text.substr(1); }\n",
          clean:
            "export function tail(text: string) { return text.slice(1); }\n",
        },
        {
          rule: "typescript/no-unsafe-argument",
          file: "packages/api/size.ts",
          typed: true,
          fail: "export function size(text: string) { return Math.abs(JSON.parse(text)); }\n",
          clean:
            "export function size(text: string) { return Math.abs(text.length); }\n",
        },
        {
          rule: "typescript/no-unsafe-assignment",
          file: "packages/api/assigned.ts",
          typed: true,
          fail: "export function assigned(text: string) { const value: string = JSON.parse(text); return value.length; }\n",
          clean:
            "export function assigned(text: string) { return text.trim().length; }\n",
        },
        {
          rule: "typescript/no-unsafe-member-access",
          file: "packages/api/member.ts",
          typed: true,
          fail: "export function member(text: string) { return JSON.parse(text).id; }\n",
          clean:
            "export function member(text: string) { return text.length; }\n",
        },
        {
          rule: "typescript/no-unsafe-return",
          file: "packages/api/returned.ts",
          typed: true,
          fail: "export function returned(text: string): string { return JSON.parse(text); }\n",
          clean:
            "export function returned(text: string): string { return text.trim(); }\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );

  it(
    "checks each policy the database and Admin repairs retired, in its workspace (VR-4)",
    () => {
      const seeds: readonly Seed[] = [
        {
          rule: "unicorn/prefer-logical-operator-over-ternary",
          file: "apps/admin/has-selection.ts",
          fail: "export function show(active: boolean, pinned: boolean) { return active ? active : pinned; }\n",
          clean:
            "export function show(active: boolean, pinned: boolean) { return active || pinned; }\n",
        },
        {
          rule: "anti-slop/no-conditional-empty-object-spread",
          file: "apps/admin/anti-slop-no-conditional-empty-object-spread.ts",
          fail: "export function options(dense: boolean) { return { size: 1, ...(dense ? { gap: 0 } : {}) }; }\n",
          clean:
            "export function options(dense: boolean) { return dense ? { gap: 0, size: 1 } : { size: 1 }; }\n",
        },
        {
          rule: "anti-slop/no-known-value-widening",
          file: "apps/admin/anti-slop-no-known-value-widening.ts",
          fail: "export const counts: Record<string, number> = { today: 1 };\n",
          clean: "export const counts = { today: 1 };\n",
        },
        {
          rule: "anti-slop/no-unknown-parameters",
          file: "apps/admin/anti-slop-no-unknown-parameters.ts",
          fail: "export function display(value: unknown) { return String(value); }\n",
          clean:
            "export function display(value: string) { return value.trim(); }\n",
        },
        {
          rule: "anti-slop/no-unsafe-dictionary-type",
          file: "apps/admin/anti-slop-no-unsafe-dictionary-type.ts",
          fail: "export type Labels = Record<string, unknown>;\n",
          clean: "export type Labels = Record<string, string>;\n",
        },
        {
          rule: "eslint/no-eq-null",
          file: "apps/admin/eslint-no-eq-null.ts",
          fail: "export function missing(value: string | null) { return value == null; }\n",
          clean:
            "export function missing(value: string | null) { return value === null; }\n",
        },
        {
          rule: "eslint/no-nested-ternary",
          file: "apps/admin/eslint-no-nested-ternary.ts",
          fail: "export function tier(amount: number) { return amount > 100 ? 'high' : amount > 10 ? 'mid' : 'low'; }\n",
          clean:
            "export function tier(amount: number) {\n  if (amount > 100) {\n    return 'high';\n  }\n\n  return amount > 10 ? 'mid' : 'low';\n}\n",
        },
        {
          rule: "eslint/no-use-before-define",
          file: "apps/admin/eslint-no-use-before-define.ts",
          fail: "export const total = base() + 1;\n\nfunction base() { return 1; }\n",
          clean:
            "function base() { return 1; }\n\nexport const total = base() + 1;\n",
        },
        {
          rule: "eslint/no-void",
          file: "apps/admin/eslint-no-void.ts",
          fail: "export function start(run: () => number) { return void run(); }\n",
          clean: "export function start(run: () => number) { run(); }\n",
        },
        {
          rule: "typescript/no-floating-promises",
          file: "apps/admin/typescript-no-floating-promises.ts",
          typed: true,
          fail: "export function start(run: () => Promise<void>) { run(); }\n",
          clean:
            "export async function start(run: () => Promise<void>) { await run(); }\n",
        },
        {
          rule: "typescript/no-non-null-assertion",
          file: "apps/admin/typescript-no-non-null-assertion.ts",
          fail: "export function first(values: readonly string[]) { return values[0]!; }\n",
          clean:
            "export function first(values: readonly string[]) { return values.at(0); }\n",
        },
        {
          rule: "typescript/no-unsafe-return",
          file: "apps/admin/typescript-no-unsafe-return.ts",
          typed: true,
          fail: "export function read(text: string): number { return JSON.parse(text); }\n",
          clean:
            "export function read(text: string): number { return Number.parseFloat(text); }\n",
        },
        {
          rule: "typescript/strict-boolean-expressions",
          file: "apps/admin/typescript-strict-boolean-expressions.ts",
          typed: true,
          fail: "export function label(count: number | null) { return count ? 'Some' : 'None'; }\n",
          clean:
            "export function label(count: number | null) { return count === null || count === 0 ? 'None' : 'Some'; }\n",
        },
        {
          rule: "typescript/strict-void-return",
          file: "apps/admin/typescript-strict-void-return.ts",
          typed: true,
          fail: "export const tap: () => void = () => 1;\n",
          clean:
            "export const tap: () => void = () => globalThis.clearTimeout(1);\n",
        },
        {
          rule: "anti-slop/no-unknown-parameters",
          file: "packages/database/display-label.ts",
          fail: "export function display(value: unknown) { return String(value); }\n",
          clean:
            "export function display(value: string) { return value.trim(); }\n",
        },
        {
          rule: "anti-slop/no-unsafe-dictionary-type",
          file: "packages/database/labels.ts",
          fail: "export type Labels = Record<string, unknown>;\n",
          clean: "export type Labels = Record<string, string>;\n",
        },
        {
          rule: "typescript/no-unsafe-type-assertion",
          file: "packages/database/grant.ts",
          typed: true,
          fail: "export function grant(input: string | null) { return input as string; }\n",
          clean:
            "export function grant(input: string | null) { return input?.trim(); }\n",
        },
      ];

      expect(seedMisses(seeds)).toEqual([]);
    },
    2 * timeout,
  );
});
