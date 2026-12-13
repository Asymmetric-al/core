import tsParser from "@typescript-eslint/parser";
import { tmpdir } from "node:os";
import path from "node:path";

import { RuleTester } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";

import {
  bannedComments,
  commentBaselineFile,
  createNoCommentsRule,
  inCommentBanScope,
  noCommentsPlugin,
} from "../../../tooling/eslint-config/no-comments.mjs";

RuleTester.afterAll = afterAll;

RuleTester.describe = describe;

RuleTester.it = it;

RuleTester.itOnly = it.only;

const root = process.cwd();

const at = (file: string) => path.join(root, file);

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    parserOptions: { ecmaFeatures: { jsx: true } },
    ecmaVersion: "latest",
    sourceType: "module",
  },
});

const allowances: Record<string, number> = {
  "packages/api/src/legacy.ts": 2,
};

const rule = createNoCommentsRule({
  root,
  allowance: (file: string) => allowances[file] ?? 0,
});

const banned = [{ messageId: "banned" }] as const;
const VITEST_ENVIRONMENT = ["@vitest", "environment"].join("-");

ruleTester.run("core/no-comments", rule, {
  valid: [
    {
      name: "Oxlint scoped directives and Oxfmt ignores",
      filename: at("packages/api/src/clean.ts"),
      code: [
        "// oxlint-disable-next-line foo -- The clock is fixed AL-2728",
        "export const time = 1;",
        "/* oxlint-disable foo -- The matrix order is significant AL-2728 */",
        "// oxfmt-ignore",
        "export const matrix = [1,0,0,1];",
        "/* oxlint-enable foo */",
      ].join("\n"),
    },
    {
      name: "a file without comments",
      filename: at("packages/api/src/clean.ts"),
      code: "export const answer = 42;",
    },
    {
      name: "an ESLint suppression with its reason",
      filename: at("packages/api/src/clean.ts"),
      code: "// eslint-disable-next-line no-console -- TODO(AL-1): replace with the logger\nconsole.log(1);",
    },
    {
      name: "a block ESLint suppression",
      filename: at("packages/api/src/clean.ts"),
      code: "/* eslint-disable no-console -- TODO(AL-1): replace with the logger */\nconsole.log(1);\n/* eslint-enable no-console */",
    },
    {
      name: "a declared global",
      filename: at("scripts/tool.mjs"),
      code: "/* global Bun */\nexport const runtime = typeof Bun;",
    },
    {
      name: "a TypeScript suppression",
      filename: at("packages/api/src/clean.ts"),
      code: "// @ts-expect-error -- the fixture passes a wrong type on purpose\nexport const value: number = 'x';",
    },
    {
      name: "a triple-slash reference",
      filename: at("apps/admin/next-types.d.ts"),
      code: '/// <reference types="node" />\nexport {};',
    },
    {
      name: "a formatter directive",
      filename: at("packages/api/src/clean.ts"),
      code: "// prettier-ignore\nexport const matrix = [1,0,\n0,1];",
    },
    {
      name: "a Vitest environment docblock",
      filename: at("tests/unit/ui/widget.test.tsx"),
      code: `/** ${VITEST_ENVIRONMENT} jsdom */\nexport {};`,
    },
    {
      name: "a Vitest environment line with options",
      filename: at("tests/unit/ui/widget.test.tsx"),
      code: `// ${VITEST_ENVIRONMENT} jsdom\n// ${VITEST_ENVIRONMENT}-options { "url": "https://example.org" }\nexport {};`,
    },
    {
      name: "bundler and coverage directives",
      filename: at("apps/admin/lib/lazy.ts"),
      code: 'export const load = () => import(/* @vite-ignore */ /* webpackChunkName: "panel" */ "./panel");\n/* v8 ignore next */\nexport const pure = /* @__PURE__ */ load();',
    },
    {
      name: "a deprecation marker",
      filename: at("packages/api/src/clean.ts"),
      code: "/** @deprecated Use `next` instead. */\nexport const previous = 1;",
    },
    {
      name: "a shebang",
      filename: at("scripts/tool.mjs"),
      code: "#!/usr/bin/env node\nexport const value = 1;",
    },
    {
      name: "a JSDoc type annotation in a JavaScript file",
      filename: at("scripts/tool.mjs"),
      code: '/** @type {import("node:fs").Stats | null} */\nexport const stats = null;',
    },
    {
      name: "the JSDoc aliases and modifiers TypeScript reads in a JavaScript file",
      filename: at("scripts/tool.mjs"),
      code: "export class Tool {\n  /** @readonly */\n  name = 1;\n  /** @override */\n  toString() { return ''; }\n  /** @arg {string} value */\n  set(value) {}\n  /** @argument {string} value */\n  put(value) {}\n}",
    },
    {
      name: "documentation tooling outside the banned trees",
      filename: at("docs/qa/tool.mjs"),
      code: "// evidence script\nexport const value = 1;",
    },
    {
      name: "a test fixture",
      filename: at("tests/fixtures/sample/input.ts"),
      code: "// the parser under test reads this line\nexport const value = 1;",
    },
    {
      name: "a generated file",
      filename: at("apps/admin/payload-types.ts"),
      code: "/* This file was automatically generated by Payload. */\nexport type Config = object;",
    },
    {
      name: "a file at its baseline",
      filename: at("packages/api/src/legacy.ts"),
      code: "// first\nexport const a = 1;\n// second\nexport const b = 2;",
    },
    {
      name: "a file below its baseline",
      filename: at("packages/api/src/legacy.ts"),
      code: "// first\nexport const a = 1;",
    },
  ],
  invalid: [
    {
      name: "a line comment",
      filename: at("packages/api/src/clean.ts"),
      code: "// explains the next line\nexport const answer = 42;",
      errors: banned,
    },
    {
      name: "a trailing comment",
      filename: at("packages/api/src/clean.ts"),
      code: "export const answer = 42; // the answer",
      errors: banned,
    },
    {
      name: "a block comment",
      filename: at("scripts/tool.mjs"),
      code: "/* explains the module */\nexport const answer = 42;",
      errors: banned,
    },
    {
      name: "a JSDoc description",
      filename: at("packages/api/src/clean.ts"),
      code: "/** Returns the answer. */\nexport const answer = () => 42;",
      errors: banned,
    },
    {
      name: "a JSX comment",
      filename: at("apps/admin/components/panel.tsx"),
      code: "export const Panel = () => <div>{/* placeholder */}</div>;",
      errors: banned,
    },
    {
      name: "a TODO",
      filename: at("tests/unit/example.test.ts"),
      code: "// TODO: cover the error path\nexport {};",
      errors: banned,
    },
    {
      name: "a root configuration file",
      filename: at("playwright.config.ts"),
      code: "// shared settings\nexport default {};",
      errors: banned,
    },
    {
      name: "prose that starts like a line directive",
      filename: at("packages/api/src/clean.ts"),
      code: "// global state is reset below\nexport const answer = 42;\n// eslint config lives elsewhere\nexport const other = 1;",
      errors: [{ messageId: "banned" }, { messageId: "banned" }],
    },
    {
      name: "a JSDoc type tag in a TypeScript file",
      filename: at("packages/api/src/clean.ts"),
      code: "/** @param {string} name the name */\nexport const greet = (name: string) => name;",
      errors: banned,
    },
    {
      name: "a JSDoc modifier in a TypeScript file",
      filename: at("packages/api/src/clean.ts"),
      code: "export class Tool {\n  /** @readonly */\n  name = 1;\n}",
      errors: banned,
    },
    {
      name: "a JSDoc description in a JavaScript file",
      filename: at("scripts/tool.mjs"),
      code: "/** Reads the file. */\nexport const read = () => 1;",
      errors: banned,
    },
    {
      name: "a file above its baseline reports every comment",
      filename: at("packages/api/src/legacy.ts"),
      code: "// first\nexport const a = 1;\n// second\nexport const b = 2;\n// third\nexport const c = 3;",
      errors: [
        { messageId: "overBaseline", data: { count: 3, allowed: 2 } },
        { messageId: "overBaseline", data: { count: 3, allowed: 2 } },
        { messageId: "overBaseline", data: { count: 3, allowed: 2 } },
      ],
    },
    {
      name: "a directive does not use up the baseline",
      filename: at("packages/api/src/legacy.ts"),
      code: "// prettier-ignore\nexport const a = 1;\n// first\n// second\n// third\nexport const b = 2;",
      errors: [
        { messageId: "overBaseline" },
        { messageId: "overBaseline" },
        { messageId: "overBaseline" },
      ],
    },
  ],
});

describe("comment ban scope", () => {
  it.each([
    "apps/admin/app/page.tsx",
    "packages/auth/middleware.ts",
    "scripts/verify/index.mjs",
    "tooling/eslint-config/no-comments.mjs",
    "tests/unit/utils.test.ts",
    "playwright.config.ts",
  ])("covers %s", (file) => {
    expect(inCommentBanScope(file)).toBe(true);
  });

  it.each([
    "docs/prds/tools/render.mjs",
    "vendor/react-pdf-packages/index.js",
    ".agents/skills/x/scripts/run.mjs",
    "tests/fixtures/sample/input.ts",
    "apps/factory-console/tests/fixtures/scale-fixture.ts",
    "apps/admin/payload-types.ts",
    "apps/admin/app/(payload)/web-studio/importMap.js",
    "apps/admin/src/migrations/20261117_040437_upload_state.ts",
    "apps/donor/bones/registry.ts",
    "apps/donor/public/maplibre/worker.js",
    "packages/database/types/currency-foundation.generated.ts",
    "scripts/archon-factory/pack/index.mjs",
    "packages/auth/README.md",
    "../outside.ts",
  ])("leaves out %s", (file) => {
    expect(inCommentBanScope(file)).toBe(false);
  });
});

describe("bannedComments", () => {
  it("keeps prose and drops machine-read comments", () => {
    const comments = [
      { type: "Line", value: " prettier-ignore" },
      { type: "Line", value: " why this exists" },
      { type: "Block", value: "* @deprecated Use next. " },
      { type: "Block", value: " global window " },
      { type: "Line", value: " global window is patched below" },
      { type: "Shebang", value: "/usr/bin/env node" },
    ];

    expect(
      bannedComments(comments, "scripts/tool.mjs").map(
        (comment: { value: string }) => comment.value,
      ),
    ).toEqual([" why this exists", " global window is patched below"]);
  });
});

describe("the rule in the shared configuration", () => {
  it("names the baseline it reads", () => {
    expect(commentBaselineFile).toBe(
      "tooling/eslint-config/comment-baseline.json",
    );
    expect(Object.keys(noCommentsPlugin.rules)).toEqual(["no-comments"]);
  });

  let directory: string;
  let findings: ReturnType<typeof lintSamples>;

  beforeAll(() => {
    directory = policyFixture();
    findings = lintSamples(
      directory,
      new Map([
        [
          "packages/auth/probe-comment.ts",
          "// a new comment\nexport const probe = 1;\n",
        ],
        [
          "apps/donor/lib/probe-comment.ts",
          "// a new comment\nexport const probe = 1;\n",
        ],
      ]),
      1,
    );
  }, timeout);

  afterAll(() => removeFixture(tmpdir(), directory));

  it.each([
    ["a library workspace", "packages/auth/probe-comment.ts"],
    ["an app workspace", "apps/donor/lib/probe-comment.ts"],
  ])("is an error through Oxlint in %s", (_name, file) => {
    expect(
      findings.filter(
        (row) => row.filename === file && row.code === "core(no-comments)",
      ),
    ).toHaveLength(1);
  });
});
