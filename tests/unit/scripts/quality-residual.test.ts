import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ESLint } from "eslint";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";

import {
  lintSamples,
  policyFixture,
  removeFixture,
  root,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const config = path.join(root, "tooling/quality/eslint-residual.config.mjs");

const residual = new ESLint({
  cwd: root,
  overrideConfigFile: config,
  allowInlineConfig: false,
});

const jsRules = ["ban-ts-comment", "no-this-alias", "triple-slash-reference"];
const hooks = ["react-hooks/config", "react-hooks/gating"];

const javascript = [
  '/// <reference path="./missing.d.ts" />',
  "// @ts-ignore",
  "export function owner() { const alias = this; return alias; }",
].join("\n");

const compiler =
  'export function Screen() { "use memo if(bad-name)"; return <div />; }';

const invalidConfig =
  'export default {reactCompiler:{ compilationMode: "invalid" }};';

const deprecated =
  'import React from "react"; export class Screen extends React.Component {componentWillMount(){} render(){return null;}}';

const legacyApi =
  'import React from "react"; export const types = React.PropTypes;';

const seeds = {
  "apps/admin/src/types.jsx": legacyApi,
  "packages/api/src/owner.mjs": javascript,
  "packages/api/src/owner.ts": javascript,
  "apps/admin/src/screen.jsx": compiler,
  "apps/admin/next.config.ts": invalidConfig,
  "apps/admin/src/old.jsx": deprecated,
  "apps/admin/src/annotated.tsx":
    'export function Screen() { "use memo"; return <div>{Date.now()}</div>; }',
};

let directory: string;
let findings: ReturnType<typeof lintSamples>;

beforeAll(() => {
  directory = policyFixture();
  findings = lintSamples(directory, new Map(Object.entries(seeds)), 1);
}, timeout);

afterAll(() => removeFixture(tmpdir(), directory));

const effectiveConfig = z.object({
  rules: z.record(z.string(), z.unknown()),
  linterOptions: z.object({ noInlineConfig: z.boolean().optional() }),
});

const codes = (file: string) =>
  findings
    .filter((row) => row.filename.replaceAll("\\", "/") === file)
    .map((row) => row.code);

async function errors(engine: ESLint, filePath: string, source: string) {
  const [result] = await engine.lintText(source, { filePath });

  if (
    !result ||
    result.fatalErrorCount ||
    result.messages.some(
      (message) =>
        message.ruleId === null && !message.message.includes("noInlineConfig"),
    )
  ) {
    throw new Error(JSON.stringify(result?.messages));
  }

  return result.messages
    .filter((message) => message.severity === 2)
    .map((message) => message.ruleId ?? "")
    .sort((a, b) => a.localeCompare(b, "en"));
}

test(
  "the three JavaScript checks still reject the API workspace seed on the bridge",
  async () => {
    const file = "packages/api/src/owner.mjs";
    const expected = jsRules.map((rule) => `@typescript-eslint/${rule}`);

    for (const rule of jsRules) {
      expect(codes(file)).not.toContain(`typescript(${rule})`);
      expect(codes("packages/api/src/owner.ts")).toContain(
        `typescript(${rule})`,
      );
    }

    for (const ext of ["js", "jsx", "mjs", "cjs"]) {
      const target = `packages/api/src/owner.${ext}`;
      await expect(errors(residual, target, javascript)).resolves.toEqual(
        expected,
      );
      await expect(
        errors(residual, target, "export function owner() { return this; }"),
      ).resolves.toEqual([]);
    }
  },
  timeout,
);

test.each([
  "scripts/probe.mjs",
  "tests/unit/probe.cjs",
  "tooling/probe.jsx",
  "probe.js",
  "tooling/quality/eslint-residual.config.mjs",
  "apps/admin/next.config.mjs",
])("extends all three JavaScript checks to %s", async (file) => {
  await expect(errors(residual, file, javascript)).resolves.toEqual(
    jsRules.map((rule) => `@typescript-eslint/${rule}`),
  );
  await expect(
    errors(residual, file, "export function owner() { return this; }"),
  ).resolves.toEqual([]);
});

test.each([
  "tests/fixtures/skills/sample.mjs",
  "scripts/archon-factory/pack/owner.js",
  "apps/admin/.next/static/runtime.js",
  "apps/admin/app/(payload)/web-studio/importMap.js",
  "docs/proofs/fixture.mjs",
  "vendor/react-pdf-packages/browser.js",
])("keeps %s out of the JavaScript bridge", async (file) => {
  await expect(residual.isPathIgnored(file)).resolves.toBe(true);
});

test.each(["admin", "donor", "missionary", "factory-console"])(
  "checks Turbo inputs in the %s build config and leaves runtime reads alone",
  async (app) => {
    const file = `apps/${app}/next.config.ts`;
    const missing = "export const flag = process.env.UNDECLARED_BUILD_PROBE;";

    await expect(errors(residual, file, missing)).resolves.toEqual([
      "turbo/no-undeclared-env-vars",
    ]);
    await expect(
      errors(residual, file, readFileSync(path.join(root, file), "utf-8")),
    ).resolves.toEqual([]);
    await expect(
      errors(residual, `apps/${app}/src/runtime.ts`, missing),
    ).resolves.toEqual([]);
  },
);

test("annotation mode is independent of the two compiler lint options", async () => {
  for (const app of ["admin", "donor", "missionary"]) {
    const source = readFileSync(
      path.join(root, "apps", app, "next.config.ts"),
      "utf-8",
    );

    expect(source).toMatch(
      /reactCompiler:\s*\{\s*compilationMode:\s*"annotation",?\s*\}/u,
    );
  }

  for (const file of [
    "apps/admin/src/screen.jsx",
    "apps/admin/next.config.ts",
  ] as const) {
    const target = path.join(root, file);

    const effective = effectiveConfig.parse(
      await residual.calculateConfigForFile(target),
    );

    expect(hooks.map((rule) => effective.rules[rule])).toEqual([[2], [2]]);
    await expect(errors(residual, target, seeds[file])).resolves.toEqual([]);
    expect(
      codes(file).filter((code) => /\((?:config|gating)\)$/u.test(code)),
    ).toEqual([]);
  }

  const annotated = "apps/admin/src/annotated.tsx";
  expect(codes(annotated)).toContain("react(purity)");
});

test("the bridge preserves compiler failures when options are supplied", async () => {
  const file = "apps/admin/src/screen.jsx";

  const gating = new ESLint({
    overrideConfigFile: config,
    overrideConfig: {
      rules: {
        "react-hooks/gating": ["error", { dynamicGating: { source: "gates" } }],
      },
    },
  });

  await expect(errors(gating, file, compiler)).resolves.toContain(
    "react-hooks/gating",
  );
  await expect(
    errors(gating, file, compiler.replace("bad-name", "flag")),
  ).resolves.toEqual([]);

  const invalid = new ESLint({
    overrideConfigFile: config,
    overrideConfig: {
      rules: { "react-hooks/config": ["error", { target: "invalid" }] },
    },
  });

  await expect(invalid.lintText(compiler, { filePath: file })).rejects.toThrow(
    /not a valid target/iu,
  );
});

test.each(["admin", "donor", "factory-console", "missionary"])(
  "retains React deprecations in %s while the typed successor has gaps",
  async (app) => {
    const file = `apps/${app}/src/old.jsx`;
    await expect(errors(residual, file, deprecated)).resolves.toEqual([
      "react/no-deprecated",
    ]);
    await expect(
      errors(
        residual,
        file,
        deprecated.replace("componentWillMount", "componentDidMount"),
      ),
    ).resolves.toEqual([]);
    await expect(errors(residual, file, legacyApi)).resolves.toEqual([
      "react/no-deprecated",
    ]);
    expect(codes("apps/admin/src/types.jsx")).not.toContain("react(no-unsafe)");
    expect(codes("apps/admin/src/old.jsx")).toContain("react(no-unsafe)");
  },
);

const unit = 'import {test} from "vitest"; test("example",()=>true);';

const property =
  'import {oracleProperty} from "@tanstack/oracles"; oracleProperty({model: ({now})=>now, check: (expected, actual) => expected === actual});';

const oracles = [
  [
    "no-disabled",
    unit.replace('test("example"', 'test.skip("example"'),
    property,
  ],
  [
    "no-oracle-disable",
    `/* eslint-disable oracle/no-disabled */\n${property}`,
    property,
  ],
  ["no-unit-test", unit, property],
  [
    "oracle-property-only",
    'import fc from "fast-check"; fc.assert(fc.property(fc.integer(), Number.isInteger));',
    property,
  ],
  ["pure-model", property.replace("=>now", "=>Date.now()"), property],
  [
    "replayable-seed",
    "export const options = {seed:Date.now()};",
    "export const options = {seed:42};",
  ],
] as const;

test.each(oracles)(
  "oracle/%s cannot be silenced on a nested oracle path",
  async (name, bad, good) => {
    const rule = `oracle/${name}`;

    for (const area of ["api", "auth"]) {
      const file = `packages/${area}/tests/oracles/nested/law.oracle.ts`;

      const effective = effectiveConfig.parse(
        await residual.calculateConfigForFile(file),
      );

      expect(effective.linterOptions.noInlineConfig).toBe(true);
      expect(effective.rules[rule]).toEqual([2]);
      await expect(errors(residual, file, bad)).resolves.toContain(rule);
      await expect(errors(residual, file, good)).resolves.toEqual([]);
      const suppressed = `/* eslint-disable ${rule} */\n${bad}`;
      const rejected = await errors(residual, file, suppressed);
      expect(rejected).toContain(rule);
      expect(rejected).toContain("oracle/no-oracle-disable");
      await expect(
        errors(
          residual,
          file,
          `/* oxlint-disable ${rule} -- The seed remains observable AL-2728 */\n${bad}`,
        ),
      ).resolves.toContain(rule);
    }
  },
);

test("the residual bridge still enforces oracle rules under preset-ignored subfolder names", async () => {
  const file = "packages/api/tests/oracles/out/law.oracle.ts";
  await expect(residual.isPathIgnored(file)).resolves.toBe(false);
  await expect(errors(residual, file, unit)).resolves.toContain(
    "oracle/no-unit-test",
  );
  await expect(
    residual.isPathIgnored("packages/api/tests/oracles/dist/bundle.js"),
  ).resolves.toBe(true);
  await expect(
    residual.isPathIgnored("packages/api/tests/oracles/out/helper.js"),
  ).resolves.toBe(true);
  await expect(
    residual.isPathIgnored(
      "packages/api/.oracle-gaps-17/tests/oracles/out/example.oracle.ts",
    ),
  ).resolves.toBe(true);
});

test("the residual bridge leaves regular tests alone and skips oracle gap copies", async () => {
  expect(
    effectiveConfig.parse(
      await residual.calculateConfigForFile("apps/admin/tests/example.test.ts"),
    ).rules["oracle/no-unit-test"],
  ).toBeUndefined();
  await expect(
    residual.isPathIgnored(
      "packages/api/.oracle-gaps-17/tests/oracles/example.oracle.ts",
    ),
  ).resolves.toBe(true);
});

test("the bridge leaves the Payload style directive to the shadcn gate", async () => {
  const file = "apps/admin/app/(payload)/layout.tsx";
  await expect(
    errors(residual, file, readFileSync(path.join(root, file), "utf-8")),
  ).resolves.toEqual([]);
});
